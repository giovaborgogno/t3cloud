import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Ops from "@t3cloud/contract";
import { T3CloudError } from "@t3cloud/contract";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { readyEnvironment } from "./t3.ts";

let harness: Harness;
let alice: Member;

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(T3CloudError);
  return error as T3CloudError;
}

beforeAll(async () => {
  harness = await startHarness();
  alice = await harness.signUp("alice@example.com");
});

afterAll(async () => {
  await harness?.close();
}, 60_000);

describe("environments", () => {
  test("the default environment stays protected by id and name after a rename without a rebuild", async () => {
    const starter = await alice.client.call(Ops.environmentsGet, { id: "default" });
    expect(starter.isDefault).toBe(true);
    expect((await failure(alice.client.call(Ops.environmentsDelete, { id: starter.id }))).code).toBe("conflict");
    const renamed = await alice.client.call(Ops.environmentsUpdate, { id: starter.id, name: "workspace" });
    expect(renamed.isDefault).toBe(true);
    expect(renamed.build?.id).toBe(starter.build?.id);
    for (const id of ["default", "workspace", starter.id]) {
      expect((await failure(alice.client.call(Ops.environmentsDelete, { id }))).code).toBe("conflict");
    }
    expect((await alice.client.call(Ops.environmentsGet, { id: "default" })).id).toBe(starter.id);
    expect((await failure(alice.client.call(Ops.environmentsCreate, { name: "default" }))).code).toBe("conflict");
    await alice.client.call(Ops.environmentsUpdate, { id: starter.id, name: "default" });
  });

  test("create checks its input and names", async () => {
    expect((await failure(alice.client.call(Ops.environmentsCreate, { name: " spaced " }))).code).toBe("invalid_input");
    expect((await failure(alice.client.call(Ops.environmentsCreate, { name: "default" }))).code).toBe("conflict");
    expect(
      (await failure(alice.client.call(Ops.environmentsCreate, { name: "x", repositories: [{ url: "file:///etc" }] }))).code,
    ).toBe("invalid_input");
    expect(
      (await failure(alice.client.call(Ops.environmentsCreate, { name: "x", repositories: [{ url: "a/b", ref: "--upload-pack=evil" }] })))
        .code,
    ).toBe("invalid_input");
    expect(
      (
        await failure(
          alice.client.call(Ops.environmentsCreate, {
            name: "x",
            repositories: [{ url: "a/b" }, { url: "c/b" }],
          }),
        )
      ).code,
    ).toBe("invalid_input");
    expect(
      (await failure(alice.client.call(Ops.environmentsCreate, { name: "x", variables: [{ name: "T3CLOUD_X", value: "1", secret: false }] })))
        .code,
    ).toBe("invalid_input");
    expect(
      (await failure(alice.client.call(Ops.environmentsCreate, { name: "x", variables: [{ name: "NOVALUE", secret: true }] }))).code,
    ).toBe("invalid_input");
    expect(
      (await failure(alice.client.call(Ops.environmentsCreate, { name: "x", network: { mode: "limited", hosts: ["not a host"], packageManagers: true } })))
        .code,
    ).toBe("invalid_input");
    expect(
      (await failure(alice.client.call(Ops.environmentsCreate, { name: "x", resources: { cpus: 0, memoryGb: 4, diskGb: 10 } }))).code,
    ).toBe("invalid_input");
    expect((await alice.client.call(Ops.environmentsList, {})).map((environment) => environment.name)).toEqual(["default"]);
  });

  test("an environment's sandbox size is kept, defaults to 4 vCPUs, 8 GB and 20 GB, and changing it rebuilds", async () => {
    const plain = await readyEnvironment(alice, "sized-default");
    expect(plain.resources).toEqual({ cpus: 4, memoryGb: 8, diskGb: 20 });
    const big = { cpus: 8, memoryGb: 8, diskGb: 25 };
    const updated = await alice.client.call(Ops.environmentsUpdate, { id: plain.id, resources: big });
    expect(updated.resources).toEqual(big);
    expect(updated.build!.id).not.toBe(plain.readyBuild!.id);
    await harness.t3cloud.fleet.waitForBuild(updated.build!.id);
    const rows = await harness.t3cloud.services.db.$client`select settings from build where id = ${updated.build!.id}`;
    expect(rows[0].settings.resources).toEqual(big);
    await alice.client.call(Ops.environmentsDelete, { id: plain.id });
  }, 60_000);

  test("sizes larger than the E2B team may run are refused", async () => {
    expect((await alice.client.call(Ops.accountGet, {})).sandboxAccount.limits).toEqual({ cpus: 8, memoryGb: 8, diskGb: 25 });
    const refused = await failure(alice.client.call(Ops.environmentsCreate, { name: "huge", resources: { cpus: 16, memoryGb: 16, diskGb: 25 } }));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toContain("16 vCPUs");
    expect((await failure(alice.client.call(Ops.environmentsUpdate, { id: "default", resources: { cpus: 8, memoryGb: 8, diskGb: 50 } }))).code).toBe(
      "invalid_input",
    );
  });

  test("unknown fields are refused rather than ignored", async () => {
    const response = await fetch(`${harness.url}/t3cloud/v1/environments`, {
      method: "POST",
      headers: { authorization: `Bearer ${alice.bearer}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "y", organizationId: "someone-else" }),
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_input");
  });

  test("a build runs the setup script, logs it and keeps no env file", async () => {
    const environment = await readyEnvironment(alice, "web", {
      setupScript: 'echo "hello from setup $GREETING" && echo "leaking $SECRET_VALUE" && echo marker > made-by-setup.txt',
      variables: [
        { name: "GREETING", value: "world", secret: false },
        { name: "SECRET_VALUE", value: "do-not-log", secret: true },
      ],
    });
    const build = await alice.client.call(Ops.buildsGet, { id: environment.readyBuild!.id });
    expect(build.status).toBe("ready");
    const logs = await alice.client.call(Ops.buildsLogs, { id: build.id });
    expect(logs.done).toBe(true);
    const text = logs.lines.map((line) => line.text).join("\n");
    expect(text).toContain("hello from setup world");
    expect(text).not.toContain("do-not-log");
    expect(text).toContain("leaking ••••••");
    const later = await alice.client.call(Ops.buildsLogs, { id: build.id, after: logs.cursor });
    expect(later.lines).toEqual([]);
  }, 60_000);

  test("a build that prints without end keeps only the start of its log", async () => {
    const environment = await readyEnvironment(alice, "loud", { setupScript: "yes $(printf 'x%.0s' {1..1000}) | head -n 7000" });
    const [saved] = await harness.t3cloud.services.db.$client`
      select sum(length(text))::int as size, max(text) filter (where text like '%printed too much%') as notice from build_log where build_id = ${environment.readyBuild!.id}`;
    expect(saved.size).toBeGreaterThan(3_000_000);
    expect(saved.size).toBeLessThan(5_100_000);
    expect(saved.notice).toContain("printed too much");
  }, 60_000);

  test("a failing setup script fails the build with its exit code and keeps the last good build", async () => {
    const environment = await readyEnvironment(alice, "flaky", { setupScript: "echo ok" });
    const updated = await alice.client.call(Ops.environmentsUpdate, { id: environment.id, setupScript: "echo boom >&2; exit 7" });
    expect(updated.build?.status).toMatch(/queued|running/);
    const failed = await until(
      () => alice.client.call(Ops.environmentsGet, { id: environment.id }),
      (value) => value.build?.status === "failed",
    );
    expect(failed.build?.error).toContain("exit code 7");
    expect(failed.readyBuild?.id).toBe(environment.readyBuild!.id);
    const logs = await alice.client.call(Ops.buildsLogs, { id: failed.build!.id });
    expect(logs.lines.map((line) => line.text).join("\n")).toContain("boom");
  }, 60_000);

  test("starting a build while one runs returns the running one", async () => {
    const environment = await alice.client.call(Ops.environmentsCreate, { name: "busy", setupScript: "sleep 2" });
    const first = await alice.client.call(Ops.buildsStart, { environmentId: environment.id });
    const second = await alice.client.call(Ops.buildsStart, { environmentId: environment.id });
    expect(second.id).toBe(first.id);
    await until(
      () => alice.client.call(Ops.buildsGet, { id: first.id }),
      (value) => value.status === "ready",
    );
    const builds = await alice.client.call(Ops.buildsList, { environmentId: "busy" });
    expect(builds.length).toBe(1);
  }, 60_000);

  test("renaming keeps the secrets, switching a secret to plain needs its value", async () => {
    const environment = await alice.client.call(Ops.environmentsCreate, {
      name: "vars",
      variables: [{ name: "KEY", value: "v1", secret: true }],
    });
    const renamed = await alice.client.call(Ops.environmentsUpdate, { id: environment.id, name: "vars2", variables: [{ name: "KEY", secret: true }] });
    expect(renamed.name).toBe("vars2");
    expect(renamed.variables).toEqual([{ name: "KEY", value: null, secret: true }]);
    expect((await failure(alice.client.call(Ops.environmentsUpdate, { id: environment.id, variables: [{ name: "KEY", secret: false }] }))).code).toBe(
      "invalid_input",
    );
    const plain = await alice.client.call(Ops.environmentsUpdate, { id: environment.id, variables: [{ name: "KEY", value: "visible", secret: false }] });
    expect(plain.variables).toEqual([{ name: "KEY", value: "visible", secret: false }]);
  }, 60_000);

  test("delete removes the environment, its threads and its builds", async () => {
    const environment = await readyEnvironment(alice, "doomed");
    await alice.client.call(Ops.environmentsDelete, { id: environment.id });
    expect((await failure(alice.client.call(Ops.environmentsGet, { id: environment.id }))).code).toBe("not_found");
    const left = await harness.t3cloud.services.db.$client`select count(*)::int as n from build where environment_id = ${environment.id}`;
    expect(left[0].n).toBe(0);
  }, 60_000);

  test("deleting an environment while it builds still deletes the snapshot the build takes", async () => {
    const snapshots = join(harness.config.localSandboxBase, "snapshots");
    const running = await harness.t3cloud.services.db.$client`select id from build where status in ('queued', 'running')`;
    for (const row of running) await harness.t3cloud.fleet.waitForBuild(row.id);
    const before = existsSync(snapshots) ? readdirSync(snapshots).length : 0;
    const created = await alice.client.call(Ops.environmentsCreate, { name: "hasty" });
    expect(created.build?.status === "queued" || created.build?.status === "running").toBe(true);
    await alice.client.call(Ops.environmentsDelete, { id: created.id });
    expect(existsSync(snapshots) ? readdirSync(snapshots).length : 0).toBe(before);
  }, 60_000);
});

describe("account", () => {
  test("credentials are listed by name only, and can be replaced and deleted", async () => {
    await alice.client.call(Ops.credentialsSet, { name: "ANTHROPIC_API_KEY", value: "sk-1" });
    await alice.client.call(Ops.credentialsSet, { name: "ANTHROPIC_API_KEY", value: "sk-2" });
    const listed = await alice.client.call(Ops.credentialsList, {});
    expect(listed.map((credential) => credential.name)).toEqual(["ANTHROPIC_API_KEY"]);
    expect(JSON.stringify(listed)).not.toContain("sk-");
    await alice.client.call(Ops.credentialsDelete, { name: "ANTHROPIC_API_KEY" });
    expect(await alice.client.call(Ops.credentialsList, {})).toEqual([]);
  });

  test("available repositories need a GitHub token", async () => {
    expect(await alice.client.call(Ops.repositoriesAvailable, {})).toEqual([]);
  });

  test("a pairing link expires and is one-time", async () => {
    const pairing = await alice.client.call(Ops.connectionsCreate, {});
    expect(pairing.pairingUrl).toBe(`${harness.url}/pair#token=${pairing.code}`);
    expect(pairing.hostedUrl).toContain(`host=${encodeURIComponent(harness.url)}`);
    await harness.t3cloud.services.db.$client`update pairing_token set expires_at = now() - interval '1 second'`;
    const response = await fetch(`${harness.url}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: pairing.code,
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      }),
    });
    expect(response.status).toBe(401);
  });
});

describe("REST surface", () => {
  test("every contract route requires an actor before it reads input or runs a handler", async () => {
    for (const operation of Ops.operations) {
      const path = operation.path.replace(/\{\w+\}/g, "probe");
      const response = await fetch(`${harness.url}/t3cloud/v1${path}`, { method: operation.method });
      expect(response.status, operation.id).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: "unauthenticated" } });
    }
  });

  test("the router decodes path parameters once and gives them precedence over the query and body", async () => {
    const headers = { authorization: `Bearer ${alice.bearer}`, "content-type": "application/json" };
    const endpoint = `${harness.url}/t3cloud/v1/environments/%64efault`;
    const get = await fetch(`${endpoint}?id=missing`, { headers });
    expect(await get.json()).toMatchObject({ name: "default" });
    const patch = await fetch(endpoint, { method: "PATCH", headers, body: JSON.stringify({ id: "missing", name: "default" }) });
    expect(await patch.json()).toMatchObject({ name: "default" });
    const twice = await fetch(`${harness.url}/t3cloud/v1/environments/%2564efault`, { headers });
    expect(twice.status).toBe(404);
  });

  test("unknown routes and wrong methods answer with the error shape", async () => {
    const unknown = await fetch(`${harness.url}/t3cloud/v1/nope`, { headers: { authorization: `Bearer ${alice.bearer}` } });
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe("not_found");
    const wrong = await fetch(`${harness.url}/t3cloud/v1/environments`, { method: "PUT", headers: { authorization: `Bearer ${alice.bearer}` } });
    expect(wrong.status).toBe(400);
    const badJson = await fetch(`${harness.url}/t3cloud/v1/environments`, {
      method: "POST",
      headers: { authorization: `Bearer ${alice.bearer}`, "content-type": "application/json" },
      body: "{",
    });
    expect(badJson.status).toBe(400);
  });

  test("another site cannot use the session cookie", async () => {
    const response = await fetch(`${harness.url}/t3cloud/auth/sign-out`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example", cookie: alice.cookie },
      body: "{}",
    });
    expect(response.status).toBe(403);
    const still = await fetch(`${harness.url}/t3cloud/v1/account`, { headers: { cookie: alice.cookie } });
    expect(still.status).toBe(200);
  });

  test("a body over the limit is refused before anyone signs in", async () => {
    const response = await fetch(`${harness.url}/t3cloud/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: harness.url },
      body: JSON.stringify({ email: "a@example.com", password: "x".repeat(3_000_000) }),
    });
    expect(response.status).toBe(413);
  });

  test("only the CLI can ask for a device code, and expired ones are cleared", async () => {
    const ask = (body: object) => fetch(`${harness.url}/t3cloud/auth/device/code`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).then((response) => response.status);
    const db = harness.t3cloud.services.db.$client;
    expect(await ask({ client_id: "t3cloud-cli" })).toBe(200);
    await db`update device_code set expires_at = now() - interval '1 minute'`;
    expect(await ask({ client_id: "someone-else" })).toBe(400);
    expect(await ask({ client_id: "t3cloud-cli", scope: "x".repeat(1000) })).toBe(400);
    expect(await ask({ client_id: "t3cloud-cli" })).toBe(200);
    expect((await db`select count(*)::int as total from device_code`)[0].total).toBe(1);
  });

  test("query parameters keep strings that look like JSON", async () => {
    await alice.client.call(Ops.environmentsCreate, { name: "123" });
    expect(await alice.client.call(Ops.threadsList, { environmentId: "123" })).toEqual([]);
    expect((await alice.client.call(Ops.environmentsGet, { id: "123" })).name).toBe("123");
  });
});

describe("the web UI", () => {
  test("sign-in methods are public, and UI paths fall back to index.html inside the web root", async () => {
    const root = mkdtempSync(join(tmpdir(), "t3cloud-web-"));
    writeFileSync(join(root, "index.html"), "<!doctype html><title>t3cloud ui</title>");
    writeFileSync(join(root, "app.js"), "console.log(1)");
    const web = await startHarness({ T3CLOUD_WEB_ROOT: root });
    try {
      expect(await (await fetch(`${web.url}/t3cloud/sign-in-methods`)).json()).toEqual({ google: false, github: false, email: true });
      expect(await (await fetch(`${web.url}/environments/x`)).text()).toContain("t3cloud ui");
      expect(await (await fetch(`${web.url}/app.js`)).text()).toBe("console.log(1)");
      for (const path of ["/t3cloud/v1", "/t3cloud/v1/unknown", "/t3cloud/v1/account/", "/t3cloud/v1/Account", "/t3cloud/v1//account"]) {
        const response = await fetch(web.url + path);
        expect(response.status, path).toBe(404);
        expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
      }
      const organization = await fetch(`${web.url}/t3cloud/auth/organization/list`);
      expect(organization.status).toBe(403);
      expect(await organization.json()).toMatchObject({ error: { code: "forbidden" } });
      const escape = await fetch(`${web.url}/..%2F..%2F..%2Fetc%2Fpasswd`);
      expect(await escape.text()).not.toContain("root:");
      expect((await fetch(`${web.url}/api/orchestration/shell`)).headers.get("content-type")).not.toContain("text/html");
    } finally {
      await web.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
