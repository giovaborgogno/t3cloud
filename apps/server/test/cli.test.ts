import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Ops from "@t3cloud/contract";
import { operations } from "@t3cloud/contract";
import { startHarness, type Harness, type Member } from "./harness.ts";

const CLI = new URL("../../cli/src/main.ts", import.meta.url).pathname;

let harness: Harness;
let alice: Member;
let apiKey: string;
const home = mkdtempSync(join(tmpdir(), "t3cloud-cli-"));

async function t3cloud(args: string[], env: Record<string, string> = {}, stdin?: string) {
  const proc = Bun.spawn(["bun", CLI, ...args], {
    env: { PATH: process.env.PATH!, HOME: home, XDG_CONFIG_HOME: join(home, "config"), T3CLOUD_URL: harness.url, ...env },
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, stdout, stderr };
}

beforeAll(async () => {
  harness = await startHarness();
  alice = await harness.signUp("alice@example.com");
  apiKey = (await alice.client.call(Ops.apiKeysCreate, { name: "cli" })).key;
});

afterAll(async () => {
  await harness?.close();
}, 60_000);

describe("t3cloud CLI", () => {
  test("help lists every operation", async () => {
    const result = await t3cloud(["help"]);
    expect(result.code).toBe(0);
    for (const op of operations) expect(result.stdout).toContain(op.summary);
  });

  test("without credentials it says how to sign in", async () => {
    const result = await t3cloud(["environments", "list"]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("t3cloud login");
  });

  test("an API key runs commands and prints JSON", async () => {
    const env = { T3CLOUD_API_KEY: apiKey };
    const created = await t3cloud(
      ["environments", "create", "--name", "cli-env", "--setup-script", "echo hi", "--variables", '[{"name":"A","value":"1","secret":false}]'],
      env,
    );
    expect(created.stderr).toBe("");
    expect(created.code).toBe(0);
    expect(JSON.parse(created.stdout).name).toBe("cli-env");
    const listed = JSON.parse((await t3cloud(["environments", "list", "--json"], env)).stdout) as Array<{ name: string }>;
    expect(listed.map((environment) => environment.name)).toEqual(["default", "cli-env"]);
    const got = JSON.parse((await t3cloud(["environments", "get", "cli-env"], env)).stdout);
    expect(got.variables).toEqual([{ name: "A", value: "1", secret: false }]);
  });

  test("an environment can choose a sandbox provider and go back to the default", async () => {
    const env = { T3CLOUD_API_KEY: apiKey };
    const run = async (...args: string[]) => {
      const result = await t3cloud(args, env);
      expect(result.stderr).toBe("");
      return JSON.parse(result.stdout);
    };
    await run("account", "set-sandbox-key", "--api-key", "daytona-key", "--provider", "daytona", "--make-default", "false");
    expect((await run("environments", "create", "chooser", "--sandbox-provider", "daytona")).sandboxProvider).toBe("daytona");
    expect((await run("environments", "update", "chooser", "--sandbox-provider", "null")).sandboxProvider).toBeNull();
    await run("environments", "delete", "chooser");
  }, 30_000);

  test("errors map to exit codes and JSON on stderr", async () => {
    const env = { T3CLOUD_API_KEY: apiKey };
    const missing = await t3cloud(["environments", "get", "nope"], env);
    expect(missing.code).toBe(4);
    expect(JSON.parse(missing.stderr).error.code).toBe("not_found");
    const invalid = await t3cloud(["environments", "create", "--name", " bad "], env);
    expect(invalid.code).toBe(2);
    const unknownFlag = await t3cloud(["environments", "create", "--nam", "x"], env);
    expect(unknownFlag.code).toBe(2);
    expect(unknownFlag.stderr).toContain("--nam");
    const unknownCommand = await t3cloud(["environments", "explode"], env);
    expect(unknownCommand.code).toBe(2);
    const badKey = await t3cloud(["account", "get"], { T3CLOUD_API_KEY: "t3cloud_wrong" });
    expect(badKey.code).toBe(3);
  });

  test("input can come from a JSON file on stdin", async () => {
    const result = await t3cloud(["credentials", "set", "--input", "-"], { T3CLOUD_API_KEY: apiKey }, JSON.stringify({ name: "OPENAI_API_KEY", value: "sk-x" }));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).name).toBe("OPENAI_API_KEY");
    expect(result.stdout).not.toContain("sk-x");
  });

  test("t3cloud login signs in with a device code that a signed-in person approves", async () => {
    const proc = Bun.spawn(["bun", CLI, "login", "--url", harness.url], {
      env: { PATH: process.env.PATH!, HOME: home, XDG_CONFIG_HOME: join(home, "login-config") },
      stdout: "pipe",
      stderr: "pipe",
    });
    const reader = proc.stderr.getReader();
    let text = "";
    while (!/enter the code (\S+)/.test(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    const userCode = /enter the code (\S+)/.exec(text)![1]!;
    expect(text).not.toContain("user_code");
    const claim = await fetch(`${harness.url}/t3cloud/auth/device?user_code=${encodeURIComponent(userCode)}`, {
      headers: { cookie: alice.cookie },
    });
    expect(claim.status).toBe(200);
    const approve = await fetch(`${harness.url}/t3cloud/auth/device/approve`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie, origin: harness.url },
      body: JSON.stringify({ userCode }),
    });
    expect(approve.status).toBe(200);
    expect(await proc.exited).toBe(0);
    const out = JSON.parse(await new Response(proc.stdout).text());
    expect(out.account.user.email).toBe("alice@example.com");
    const listed = await t3cloud(["environments", "list"], { XDG_CONFIG_HOME: join(home, "login-config") });
    expect(listed.code).toBe(0);
    const saved = await Bun.file(join(home, "login-config/t3cloud/credentials.json")).json();
    const session = () => fetch(`${harness.url}/t3cloud/v1/account`, { headers: { authorization: `Bearer ${saved.token}` } }).then((response) => response.status);
    expect(await session()).toBe(200);
    expect((await t3cloud(["logout"], { XDG_CONFIG_HOME: join(home, "login-config") })).code).toBe(0);
    expect(await session()).toBe(401);
    expect((await t3cloud(["environments", "list"], { XDG_CONFIG_HOME: join(home, "login-config") })).code).toBe(3);
  }, 30_000);
});
