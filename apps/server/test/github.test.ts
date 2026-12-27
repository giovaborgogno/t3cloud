import { expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { githubName } from "@t3cloud/contract";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../src/config.ts";
import { startHarness } from "./harness.ts";
import { readyEnvironment } from "./t3.ts";
import { cloneLocally, connectGitHub, mockGitHub, signInToGitHub } from "./fixtures/github.ts";

test("GitHub names are exact and never match other hosts or URL credentials", () => {
  expect(githubName("https://github.com/Octo/Demo.git")).toBe("octo/demo");
  expect(githubName("octo/demo")).toBe("octo/demo");
  for (const url of ["https://github.com.evil.org/octo/demo", "https://github.com@evil.org/octo/demo", "octo/demo/sub", "http://github.com/octo/demo"])
    expect(githubName(url)).toBeUndefined();
});

test("the gh shim never runs itself when T3CLOUD_GH points back at it", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3cloud-gh-"));
  try {
    const gh = join(dir, "gh");
    cpSync(new URL("../src/sandbox/agents/github.mjs", import.meta.url), gh);
    chmodSync(gh, 0o700);
    writeFileSync(join(dir, "tokens"), JSON.stringify({ "*": "ghu_token" }));
    const result = Bun.spawnSync(["node", gh, "config", "get", "http_unix_socket"], {
      env: { ...process.env, T3CLOUD_GH: gh },
      timeout: 20_000,
    });
    expect(result.exitedDueToTimeout).toBeFalsy();
    expect(result.signalCode).toBeFalsy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("private app registration, one personal login, read-only clone and personal Git and gh after wake", async () => {
  const h = await startHarness({ T3CLOUD_SIGNUP: "open", T3CLOUD_GITHUB_APP_VISIBILITY: "private" });
  try {
    const mock = mockGitHub();
    Object.assign(h.t3cloud.fleet.github, { request: mock.request });
    const alice = await h.signUp("octo@example.com");
    const bob = await h.signUp("bob@example.com");
    const { client } = alice;
    const auth = (input: Ops.InputOf<typeof Ops.githubAuth>) => client.call(Ops.githubAuth, input);
    const registration = await auth({ action: "register" });
    const state = new URL(registration.url!).searchParams.get("state")!;
    const manifest = JSON.parse(registration.manifest!);
    expect(manifest).not.toHaveProperty("hook_attributes");
    expect(manifest).toMatchObject({
      url: "https://t3cloud.dev", redirect_url: h.url + "/github",
      public: false, setup_url: h.url + "/github", callback_urls: [h.url + "/github"],
      default_permissions: { pull_requests: "write", actions: "write", workflows: "write", checks: "read", members: "read" },
    });
    const complete = { action: "complete" as const, state, code: "registration" };
    await expect(bob.client.call(Ops.githubAuth, complete)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await auth(complete)).toEqual({ url: "https://github.com/apps/t3cloud-demo/installations/new" });
    await expect(auth(complete)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await bob.client.call(Ops.repositoriesAvailable, {})).toEqual([]);
    expect(await client.call(Ops.repositoriesAvailable, {})).toEqual([]);
    const { url } = await auth({ action: "identify" });
    const params = new URL(url!).searchParams;
    const oauth = { action: "complete" as const, state: params.get("state")!, code: "sample" };
    await expect(bob.client.call(Ops.githubAuth, oauth)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await auth(oauth)).toEqual({});
    expect((await client.call(Ops.githubStatus, {})).manageUrl).toBe("https://github.com/settings/installations/27");
    expect(mock.challenge).toBe(params.get("code_challenge")!);
    await expect(auth(oauth)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await client.call(Ops.repositoriesAvailable, { query: "DEMO" })).toHaveLength(1);
    expect((await client.call(Ops.repositoriesAvailable, {})).map((repo) => repo.fullName)).toEqual(["octo/demo", "octo/other"]);
    const status = await client.call(Ops.githubStatus, {});
    expect(status).toMatchObject({ login: "octo", manageUrl: "https://github.com/settings/installations/27" });
    expect((await bob.client.call(Ops.githubStatus, {})).login).toBeNull();
    await bob.client.call(Ops.githubAuth, { action: "disconnect" });
    const { db, provider } = h.t3cloud.services;
    expect(JSON.stringify(await db.$client`select * from github_account`)).not.toMatch(/ghu_|ghr_|client-secret|PRIVATE KEY/);
    await client.call(Ops.credentialsSet, { name: "GITHUB_TOKEN", value: "ghp_manual" });
    const exec = provider.exec.bind(provider);
    provider.exec = async (account, ref, command, opts) => {
      if (command.includes("git clone -q")) {
        const root = provider.root(account, ref);
        command = "cd " + root + "/build/workspace && git init -q demo && cd demo && git remote add origin https://github.com/octo/demo.git && git commit --allow-empty -qm initial";
      }
      return exec(account, ref, command, opts);
    };
    const env = await readyEnvironment(alice, "personal", {
      repositories: [{ url: "octo/demo" }],
      setupScript: `set -e
test "$GITHUB_TOKEN" = ghs_read
test -z "$GH_TOKEN"
printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill | grep -q password=ghs_read
! printf 'protocol=https\\nhost=example.org\\n\\n' | git credential fill 2>/dev/null
echo "$GITHUB_TOKEN"`,
    });
    expect(JSON.stringify(await db.$client`select text from build_log`)).not.toContain("ghs_read");
    expect(mock.tokenRequests.at(-1)).toEqual({ repository_ids: [41], permissions: { contents: "read" } });
    const org = (await client.call(Ops.accountGet, {})).organization.id;
    const threadId = crypto.randomUUID();
    const started = await h.t3cloud.fleet.startThread({
      userId: alice.userId, organizationId: org, environmentId: env.id, projectId: env.repositories[0].id, threadId,
    });
    const account = await h.t3cloud.fleet.account(org);
    const ref = (await provider.list(account)).find((item) => item.metadata.t3cloudThread === threadId)!.ref;
    const root = provider.root(account, ref);
    expect(readFileSync(root + "/env", "utf8")).not.toMatch(/gh[upsr]_/);
    expect(JSON.parse(readFileSync(root + "/github/tokens", "utf8"))).toEqual({ "*": "ghu_renewed" });
    expect(mock.renewals).toBe(1);
    const check = async () => {
      const result = await exec(account, ref, `set -e
. ${root}/env
cd ${started.worktreePath}
git config user.email
printf 'protocol=https\\nhost=github.com\\npath=octo/demo.git\\n\\n' | git credential fill
printf 'protocol=https\\nhost=github.com\\npath=octo/other.git\\n\\n' | git credential fill | grep -q password=ghu_renewed
! printf 'protocol=https\\nhost=example.org\\npath=octo/demo.git\\n\\n' | git credential fill 2>/dev/null
cd /
export T3CLOUD_GH=/usr/bin/env
gh | grep '^GH_TOKEN='`);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("23+octo@users.noreply.github.com");
      expect(result.stdout).toContain("password=ghu_renewed");
      expect(result.stdout).toContain("GH_TOKEN=ghu_renewed");
    };
    await check();
    await client.call(Ops.threadsSleep, { id: threadId });
    await client.call(Ops.threadsWake, { id: threadId });
    await check();
    expect(mock.logins).toBe(1);
    await auth({ action: "disconnect" });
    expect(mock.revoked).toBe(true);
    expect(readFileSync(root + "/github/tokens", "utf8")).toBe("{}");
    expect((await client.call(Ops.githubStatus, {})).app).toBeNull();
    await client.call(Ops.threadsSleep, { id: threadId });
    await client.call(Ops.threadsWake, { id: threadId });
    expect(readFileSync(root + "/github/tokens", "utf8")).toBe("{}");
  } finally {
    await h.close();
  }
}, 120_000);

test("threads get GitHub back when their owner reconnects, awake or asleep, and nobody else's connection reaches them", async () => {
  const h = await startHarness({ T3CLOUD_SIGNUP: "open" });
  try {
    const alice = await h.signUp("octo@example.com");
    const bob = await h.signUp("bob@example.com");
    const mock = await connectGitHub(h, alice);
    cloneLocally(h);
    const { client } = alice;
    const { fleet, services: { db, provider } } = h.t3cloud;
    const env = await readyEnvironment(alice, "reconnect", { repositories: [{ url: "octo/demo" }] });
    const organizationId = (await client.call(Ops.accountGet, {})).organization.id;
    const bobOrganizationId = (await bob.client.call(Ops.accountGet, {})).organization.id;
    const account = await fleet.account(organizationId);
    const start = async () => {
      const threadId = crypto.randomUUID();
      await fleet.startThread({ userId: alice.userId, organizationId, environmentId: env.id, projectId: env.repositories[0].id, threadId });
      const { ref } = (await provider.list(account)).find((item) => item.metadata.t3cloudThread === threadId)!;
      return {
        tokens: () => JSON.parse(readFileSync(provider.root(account, ref) + "/github/tokens", "utf8")),
        identity: async () => (await provider.exec(account, ref, "git config --global user.name; git config --global user.email")).stdout.trim().split("\n"),
        setEmail: (email: string) => provider.exec(account, ref, `git config --global user.email ${email}`),
        sleep: () => client.call(Ops.threadsSleep, { id: threadId }),
        wake: () => client.call(Ops.threadsWake, { id: threadId }),
      };
    };
    const awake = await start();
    const asleep = await start();
    const customized = await start();
    const threads = [awake, asleep, customized];
    const connected = { "*": "ghu_renewed" };
    const octo = ["octo", "23+octo@users.noreply.github.com"];
    for (const thread of threads) {
      expect(thread.tokens()).toEqual(connected);
      expect(await thread.identity()).toEqual(octo);
    }
    await customized.setEmail("me@example.com");
    const bindings = async () => (await db.$client`select github_binding from sandbox where thread_id is not null`).map((row: { github_binding: { accountId: string } }) => row.github_binding);
    const [binding] = await bindings();

    await client.call(Ops.githubAuth, { action: "disconnect" });
    for (const thread of threads) expect(thread.tokens()).toEqual({});
    await asleep.sleep();
    mock.user = { id: 77, login: "bobby" };
    await signInToGitHub(bob);
    expect(awake.tokens()).toEqual({});
    await asleep.wake();
    expect(asleep.tokens()).toEqual({});
    await asleep.sleep();

    mock.user = { id: 23, login: "octo" };
    await signInToGitHub(alice);
    expect(await db.$client`select id from github_account where id = ${binding.accountId}`).toHaveLength(0);
    expect(awake.tokens()).toEqual(connected);
    expect(await awake.identity()).toEqual(octo);
    expect(asleep.tokens()).toEqual({});
    await asleep.wake();
    expect(asleep.tokens()).toEqual(connected);
    expect(await asleep.identity()).toEqual(octo);

    await client.call(Ops.githubAuth, { action: "disconnect" });
    await asleep.sleep();
    mock.user = { id: 31, login: "hubot" };
    await signInToGitHub(alice);
    await asleep.wake();
    for (const thread of threads) expect(thread.tokens()).toEqual(connected);
    for (const thread of [awake, asleep]) expect(await thread.identity()).toEqual(["hubot", "31+hubot@users.noreply.github.com"]);
    expect(await customized.identity()).toEqual(["octo", "me@example.com"]);
    expect(new Set((await bindings()).map((saved: { accountId: string }) => saved.accountId))).toEqual(new Set([binding.accountId]));

    const lease = (owner: { userId: string; organizationId: string }) => fleet.github.lease(owner, binding);
    expect((await lease({ userId: alice.userId, organizationId })).user?.login).toBe("hubot");
    expect((await lease({ userId: bob.userId, organizationId: bobOrganizationId })).user?.login).toBe("bobby");
    expect((await lease({ userId: bob.userId, organizationId })).tokens).toEqual({});
    expect((await lease({ userId: alice.userId, organizationId: bobOrganizationId })).tokens).toEqual({});
  } finally {
    await h.close();
  }
}, 180_000);

test("a private app can be registered in an organization as an advanced option", async () => {
  const h = await startHarness({ T3CLOUD_GITHUB_APP_VISIBILITY: "private" });
  try {
    const { client } = await h.signUp("owner@example.com");
    const start = await client.call(Ops.githubAuth, { action: "register", organization: "team" });
    expect(new URL(start.url!).pathname).toBe("/organizations/team/settings/apps/new");
    expect(JSON.parse(start.manifest!).public).toBe(false);
    expect(await client.call(Ops.githubStatus, {})).toMatchObject({ visibility: "private" });
  } finally {
    await h.close();
  }
}, 60_000);

test("by default one public app login covers all user installations while builds stay scoped", async () => {
  const h = await startHarness();
  try {
    const mock = mockGitHub();
    const { github } = h.t3cloud.fleet;
    Object.assign(github, { request: mock.request });
    const { client, userId } = await h.signUp("owner@example.com");
    const { organization } = await client.call(Ops.accountGet, {});
    const owner = { userId, organizationId: organization.id };
    async function complete(input: Ops.InputOf<typeof Ops.githubAuth>) {
      const result = await client.call(Ops.githubAuth, input);
      if (input.action === "register") expect(JSON.parse(result.manifest!).public).toBe(true);
      const state = new URL(result.url!).searchParams.get("state")!;
      return client.call(Ops.githubAuth, { action: "complete", code: input.action === "register" ? "registration" : "oauth", state });
    }
    await expect(client.call(Ops.githubAuth, { action: "register", organization: "team" })).rejects.toMatchObject({ code: "invalid_input" });
    await complete({ action: "register" });
    expect(await client.call(Ops.repositoriesAvailable, {})).toEqual([]);
    await complete({ action: "identify" });
    const available = await client.call(Ops.repositoriesAvailable, {});
    expect(available.map((repo) => repo.fullName)).toEqual(["octo/demo", "octo/other", "team/private"]);
    const settings = {
      name: "multi", setupScript: "", variables: [], providers: { enabled: [] },
      network: { mode: "full" as const, packageManagers: false, hosts: [] },
      repositories: ["octo/other", "team/private"].map((url) => ({ url, id: url, folder: url.split("/")[1], ref: null })),
    };
    expect(await github.build(owner, settings, [])).toEqual({ tokens: { "octo/other": "ghs_read", "team/private": "ghs_team" } });
    expect(mock.tokenRequests).toEqual([42, 43].map((id) => ({ repository_ids: [id], permissions: { contents: "read" } })));
    const binding = await github.bind(owner, {});
    expect((await github.lease(owner, binding!)).tokens).toEqual({ "*": "ghu_renewed" });
    expect((await github.lease({ ...owner, userId: "other" }, binding!)).tokens).toEqual({});
    mock.teamAccess = false;
    const remaining: string[] = [];
    expect(await github.build(owner, settings, remaining)).toEqual({ token: "ghs_read" });
    expect(remaining).toEqual(["ghs_read"]);
    expect(mock.tokenRequests.slice(2)).toEqual([{ repository_ids: [42], permissions: { contents: "read" } }]);
    expect(mock.logins).toBe(1);
    expect(mock.renewals).toBe(1);
  } finally {
    await h.close();
  }
}, 60_000);

test("one deployment GitHub App serves every person without registering their own", async () => {
  const mock = mockGitHub();
  const h = await startHarness({
    T3CLOUD_SIGNUP: "open",
    T3CLOUD_GITHUB_APP_VISIBILITY: "public",
    T3CLOUD_GITHUB_APP_CLIENT_ID: "Iv1.demo",
    T3CLOUD_GITHUB_APP_CLIENT_SECRET: "client-secret",
    T3CLOUD_GITHUB_APP_PRIVATE_KEY: mock.pem.replaceAll("\n", "\\n"),
  });
  try {
    Object.assign(h.t3cloud.fleet.github, { request: mock.request });
    const alice = await h.signUp("octo@example.com");
    const bob = await h.signUp("bob@example.com");
    for (const person of [alice, bob])
      expect(await person.client.call(Ops.githubStatus, {})).toEqual({ app: "t3cloud-demo", login: null, manageUrl: null, visibility: "public" });
    const start = await alice.client.call(Ops.githubAuth, { action: "register" });
    expect(start.manifest).toBeUndefined();
    const params = new URL(start.url!).searchParams;
    expect(new URL(start.url!).pathname).toBe("/login/oauth/authorize");
    expect(params.get("client_id")).toBe("Iv1.demo");
    const oauth = { action: "complete" as const, state: params.get("state")!, code: "sample" };
    await expect(bob.client.call(Ops.githubAuth, oauth)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await alice.client.call(Ops.githubAuth, oauth)).toEqual({});
    expect((await alice.client.call(Ops.githubAuth, { action: "install" })).url).toBe("https://github.com/apps/t3cloud-demo/installations/new");
    expect((await alice.client.call(Ops.repositoriesAvailable, {})).map((repo) => repo.fullName))
      .toEqual(["octo/demo", "octo/other", "team/private"]);
    expect(await alice.client.call(Ops.githubStatus, {})).toMatchObject({ app: "t3cloud-demo", login: "octo" });
    expect(await bob.client.call(Ops.repositoriesAvailable, {})).toEqual([]);
    expect((await bob.client.call(Ops.githubStatus, {})).login).toBeNull();
    const { db } = h.t3cloud.services;
    expect(JSON.stringify(await db.$client`select * from github_account`)).not.toMatch(/ghu_|ghr_|client-secret|PRIVATE KEY/);
    expect(mock.appLookups).toBe(1);
    await alice.client.call(Ops.githubAuth, { action: "disconnect" });
    expect(mock.revoked).toBe(true);
    expect(await alice.client.call(Ops.githubStatus, {})).toMatchObject({ app: "t3cloud-demo", login: null });
  } finally {
    await h.close();
  }
}, 60_000);

test("the deployment GitHub App needs its client ID, secret and private key together", () => {
  expect(() => readConfig({ T3CLOUD_GITHUB_APP_CLIENT_ID: "Iv1.demo" })).toThrow("T3CLOUD_GITHUB_APP_PRIVATE_KEY");
  expect(readConfig({}).githubApp).toBeNull();
  expect(readConfig({
    T3CLOUD_GITHUB_APP_CLIENT_ID: "Iv1.demo", T3CLOUD_GITHUB_APP_CLIENT_SECRET: "secret", T3CLOUD_GITHUB_APP_PRIVATE_KEY: "-----BEGIN\\nKEY",
  }).githubApp?.privateKey).toBe("-----BEGIN\nKEY");
});
