import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { T3CloudClient, T3CloudError } from "@t3cloud/contract";
import { resetPassword } from "../src/auth/reset-password.ts";
import payloads from "./fixtures/t3-payloads.json" with { type: "json" };
import { METHODS } from "../src/gateway/rpc.ts";
import { modelToken } from "../src/relay/token.ts";
import { link } from "./fixtures/link.ts";
import { modelUpstream } from "./fixtures/model-upstream.ts";
import { startRelay } from "./fixtures/relay.ts";
import { startHarness, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import { attach, launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

const fixtures = payloads as Record<string, Record<string, unknown>>;

const models = modelUpstream();
let harness: Harness;
let alice: Member;
let bob: Member;
let aliceRpc: RawRpc;
let bobRpc: RawRpc;
let aliceEnvironment: Ops.OutputOf<typeof Ops.environmentsGet>;
let aliceThread: string;
let aliceWorktree: string;
let aliceProject: string;
let aliceOrganization: string;
const relay = startRelay();

async function refused(promise: Promise<unknown>, codes: string[] = ["not_found"]) {
  const error = await promise.then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(T3CloudError);
  expect(codes).toContain((error as T3CloudError).code);
}

beforeAll(async () => {
  harness = await startHarness(
    { T3CLOUD_SIGNUP: "open", T3CLOUD_PERSONAL_PROVIDERS: "1", T3CLOUD_T3_CONNECT_URL: relay.url },
    models.origins,
  );
  alice = await harness.signUp("alice@example.com");
  bob = await harness.signUp("bob@example.com");
  aliceOrganization = (await alice.client.call(Ops.accountGet, {})).organization.id;
  await alice.client.call(Ops.credentialsSet, { name: "GITHUB_TOKEN", value: "ghp_alice_secret_value" });
  aliceEnvironment = await readyEnvironment(alice, "alice-app", {
    variables: [
      { name: "PLAIN", value: "alice-plain", secret: false },
      { name: "HIDDEN", value: "alice-hidden-value", secret: true },
    ],
  });
  aliceRpc = await openRpc(harness, (await pair(harness, alice)).token);
  bobRpc = await openRpc(harness, (await pair(harness, bob)).token);
  const shell = await aliceRpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 1);
  aliceProject = (shell.chunks[0] as { snapshot: { projects: Array<{ id: string; title: string }> } }).snapshot.projects.find(
    (project) => project.title === "alice-app",
  )!.id;
  aliceThread = crypto.randomUUID();
  const launched = await aliceRpc.call("orchestration.launchThread", launchPayload(aliceProject, aliceThread), 1, 60_000);
  expect(launched.exit?._tag).toBe("Success");
  aliceWorktree = (launched.exit!.value as { projection: { thread: { worktreePath: string } } }).projection.thread.worktreePath;
}, 120_000);

afterAll(async () => {
  aliceRpc?.close();
  bobRpc?.close();
  await harness?.close();
  models.stop();
}, 60_000);

describe("each sign-up gets its own organization", () => {
  test("GitHub registration state belongs to one user and organization", async () => {
    const start = await alice.client.call(Ops.githubAuth, { action: "register" });
    const state = new URL(start.url!).searchParams.get("state")!;
    await refused(bob.client.call(Ops.githubAuth, { action: "complete", state, code: "not-a-code" }), ["invalid_input"]);
    expect(await bob.client.call(Ops.githubStatus, {})).toEqual({ app: null, login: null, manageUrl: null, visibility: "private" });
    await refused(bob.client.call(Ops.githubAuth, { action: "identify" }));
    expect(await bob.client.call(Ops.repositoriesAvailable, {})).toEqual([]);
  });

  test("two people, two organizations, two keys, a default environment each", async () => {
    const a = await alice.client.call(Ops.accountGet, {});
    const b = await bob.client.call(Ops.accountGet, {});
    expect(a.organization.id).not.toBe(b.organization.id);
    const rows = await harness.t3cloud.services.db.$client`select organization_id, wrapped_key from organization_key`;
    expect(rows.length).toBe(2);
    expect(rows[0].wrapped_key).not.toBe(rows[1].wrapped_key);
    const bobEnvironments = await bob.client.call(Ops.environmentsList, {});
    expect(bobEnvironments.map((environment) => environment.name)).toEqual(["default"]);
    expect(bobEnvironments[0]!.isDefault).toBe(true);
    await refused(alice.client.call(Ops.environmentsDelete, { id: bobEnvironments[0]!.id }));
    await refused(bob.client.call(Ops.environmentsDelete, { id: "default" }), ["conflict"]);
  });

  test("open sign-up without a deployment key asks for each person's own E2B key", async () => {
    const e2b = await startHarness({ T3CLOUD_SIGNUP: "open", T3CLOUD_SANDBOX: "e2b", E2B_API_KEY: "deployment-key-not-shared" });
    try {
      const carol = await e2b.signUp("carol@example.com");
      const account = await carol.client.call(Ops.accountGet, {});
      expect(account.sandboxAccount.configured).toBe(false);
      await refused(carol.client.call(Ops.buildsStart, { environmentId: "default" }), ["sandbox_account_missing"]);
      await refused(carol.client.call(Ops.accountSetSandboxKey, { apiKey: "e2b_not_a_real_key_0000000000" }), ["invalid_input"]);
    } finally {
      await e2b.close();
    }
  }, 60_000);
});

describe("the REST API keeps organizations apart", () => {
  test("open sign-up keeps personal provider accounts per person when opted in", async () => {
    expect(await bob.client.call(Ops.providersList, {})).toEqual({ enabled: true, connected: [] });
  });

  test("Bob sees none of Alice's things", async () => {
    expect((await bob.client.call(Ops.environmentsList, {})).map((environment) => environment.name)).toEqual(["default"]);
    expect(await bob.client.call(Ops.credentialsList, {})).toEqual([]);
    expect(await bob.client.call(Ops.threadsList, {})).toEqual([]);
    expect(await bob.client.call(Ops.connectionsList, {})).toHaveLength(1);
  });

  test("Bob cannot read, change, build, or delete Alice's environment by id or name", async () => {
    await refused(bob.client.call(Ops.environmentsGet, { id: aliceEnvironment.id }));
    await refused(bob.client.call(Ops.environmentsGet, { id: "alice-app" }));
    await refused(bob.client.call(Ops.environmentsUpdate, { id: aliceEnvironment.id, name: "pwned" }));
    await refused(bob.client.call(Ops.environmentsDelete, { id: aliceEnvironment.id }));
    await refused(bob.client.call(Ops.buildsStart, { environmentId: aliceEnvironment.id }));
    await refused(bob.client.call(Ops.buildsList, { environmentId: aliceEnvironment.id }));
    await refused(bob.client.call(Ops.buildsGet, { id: aliceEnvironment.build!.id }));
    await refused(bob.client.call(Ops.buildsLogs, { id: aliceEnvironment.build!.id }));
    expect((await alice.client.call(Ops.environmentsGet, { id: aliceEnvironment.id })).name).toBe("alice-app");
  });

  test("Bob cannot start an agent in Alice's environment", async () => {
    await refused(bob.client.call(Ops.environmentsSetUpWithAgent, { id: aliceEnvironment.id }));
  });

  test("Bob cannot touch Alice's thread", async () => {
    await refused(bob.client.call(Ops.threadsGet, { id: aliceThread }));
    await refused(bob.client.call(Ops.threadsSleep, { id: aliceThread }));
    await refused(bob.client.call(Ops.threadsWake, { id: aliceThread }));
    await refused(bob.client.call(Ops.threadsDelete, { id: aliceThread }));
    expect((await alice.client.call(Ops.threadsGet, { id: aliceThread })).id).toBe(aliceThread);
  });

  test("a token of Alice's sandbox never uses Bob's model key", async () => {
    const { services } = harness.t3cloud;
    const [{ id: sandboxId }] = await services.db.$client`select id from sandbox where thread_id = ${aliceThread}`;
    const { id: bobOrganization } = (await bob.client.call(Ops.accountGet, {})).organization;
    const ask = async (organizationId: string) => {
      const headers = { "x-api-key": modelToken(services, { organizationId, sandboxId }) };
      const { status } = await fetch(`${harness.url}/t3cloud/models/anthropic/v1/messages`, { method: "POST", headers, body: "{}" });
      return { status, keys: models.requests.splice(0).map((request) => request.headers["x-api-key"]) };
    };
    await bob.client.call(Ops.credentialsSet, { name: "ANTHROPIC_API_KEY", value: "sk-ant-bob" });
    expect(await ask(aliceOrganization)).toEqual({ status: 401, keys: [] });
    expect(await ask(bobOrganization)).toEqual({ status: 401, keys: [] });
    await alice.client.call(Ops.credentialsSet, { name: "ANTHROPIC_API_KEY", value: "sk-ant-alice" });
    expect(await ask(aliceOrganization)).toEqual({ status: 200, keys: ["sk-ant-alice"] });
    for (const { client } of [alice, bob]) await client.call(Ops.credentialsDelete, { name: "ANTHROPIC_API_KEY" });
  });

  test("Bob cannot delete Alice's credential or revoke her connections", async () => {
    await bob.client.call(Ops.credentialsDelete, { name: "GITHUB_TOKEN" });
    expect((await alice.client.call(Ops.credentialsList, {})).map((credential) => credential.name)).toEqual(["GITHUB_TOKEN"]);
    const aliceConnection = (await alice.client.call(Ops.connectionsList, {}))[0]!;
    await refused(bob.client.call(Ops.connectionsRevoke, { id: aliceConnection.id }));
  });

  test("Bob cannot see or use Alice's sandbox provider key", async () => {
    await alice.client.call(Ops.accountSetSandboxKey, { provider: "superserve", apiKey: "alice-superserve-key", makeDefault: false });
    const bobs = await bob.client.call(Ops.accountSandboxProviders, {});
    expect(bobs.filter((provider) => provider.configured || provider.active)).toEqual([]);
    await refused(bob.client.call(Ops.accountUseSandboxProvider, { provider: "superserve" }), ["precondition_failed"]);
    await refused(bob.client.call(Ops.environmentsUpdate, { id: "default", sandboxProvider: "superserve" }), ["precondition_failed"]);
    await refused(bob.client.call(Ops.environmentsCreate, { name: "borrowed", sandboxProvider: "superserve" }), ["precondition_failed"]);
    await refused(bob.client.call(Ops.environmentsUpdate, { id: aliceEnvironment.id, sandboxProvider: null }));
    const spoof = new T3CloudClient({ baseUrl: harness.url, bearer: bob.bearer, organizationId: aliceOrganization });
    await refused(spoof.call(Ops.accountSandboxProviders, {}), ["forbidden"]);
    await refused(spoof.call(Ops.accountUseSandboxProvider, { provider: "superserve" }), ["forbidden"]);
    await refused(spoof.call(Ops.accountSetSandboxKey, { provider: "superserve", apiKey: "bobs-key-for-alice" }), ["forbidden"]);
    const alices = await alice.client.call(Ops.accountSandboxProviders, {});
    expect(alices.filter((provider) => provider.active).map(({ id }) => id)).toEqual(["superserve"]);
  });

  test("Bob cannot act in Alice's organization by naming it", async () => {
    const spoof = new T3CloudClient({ baseUrl: harness.url, bearer: bob.bearer, organizationId: aliceOrganization });
    await refused(spoof.call(Ops.environmentsList, {}), ["forbidden"]);
    await refused(spoof.call(Ops.credentialsList, {}), ["forbidden"]);
  });

  test("Bob cannot read or change Alice's usage or limits", async () => {
    const alices = await alice.client.call(Ops.usageGet, {});
    expect(alices.environments.map(({ name }) => name)).toContain("alice-app");
    expect(alices.threads.map(({ id }) => id)).toEqual([aliceThread]);
    const set = await alice.client.call(Ops.usageSetLimits, { maxRunning: 50, monthlyHours: 900 });

    const bobs = await bob.client.call(Ops.usageGet, {});
    expect(bobs.environments.filter(({ name }) => name !== "default")).toEqual([]);
    expect(bobs.threads).toEqual([]);
    expect(await bob.client.call(Ops.usageLimits, {})).toEqual({ maxRunning: null, monthlyBudgetUsd: null, monthlyHours: null, rates: [] });
    await bob.client.call(Ops.usageSetLimits, { maxRunning: 1 });
    await bob.client.call(Ops.usageSetLimits, { maxRunning: null });
    const spoof = new T3CloudClient({ baseUrl: harness.url, bearer: bob.bearer, organizationId: aliceOrganization });
    await refused(spoof.call(Ops.usageGet, {}), ["forbidden"]);
    await refused(spoof.call(Ops.usageLimits, {}), ["forbidden"]);
    await refused(spoof.call(Ops.usageSetLimits, { maxRunning: null }), ["forbidden"]);
    expect(await alice.client.call(Ops.usageLimits, {})).toEqual(set);
  });

  test("another member sees the organization's totals, not Alice's threads, and cannot change the limits", async () => {
    const dana = await harness.signUp("dana@example.com");
    await harness.t3cloud.services.db.$client`insert into member (id, organization_id, user_id, role, created_at)
      values (${crypto.randomUUID()}, ${aliceOrganization}, ${dana.userId}, 'member', now())`;
    const member = new T3CloudClient({ baseUrl: harness.url, bearer: dana.bearer, organizationId: aliceOrganization });
    const usage = await member.call(Ops.usageGet, {});
    expect(usage.environments.map(({ name }) => name)).toContain("alice-app");
    expect(usage.threads).toEqual([]);
    await refused(member.call(Ops.usageSetLimits, { maxRunning: null }), ["forbidden"]);
  });

  test("an API key acts only as its owner", async () => {
    const created = await bob.client.call(Ops.apiKeysCreate, { name: "ci" });
    const keyed = new T3CloudClient({ baseUrl: harness.url, apiKey: created.key });
    expect((await keyed.call(Ops.accountGet, {})).user.email).toBe("bob@example.com");
    await refused(keyed.call(Ops.providersList, {}), ["forbidden"]);
    await refused(keyed.call(Ops.providersAuth, { provider: "codex", action: "start" }), ["forbidden"]);
    await refused(keyed.call(Ops.environmentsGet, { id: aliceEnvironment.id }));
    const aliceKeys = await alice.client.call(Ops.apiKeysList, {});
    expect(aliceKeys).toEqual([]);
    await refused(alice.client.call(Ops.apiKeysDelete, { id: created.id }));
    await bob.client.call(Ops.apiKeysDelete, { id: created.id });
    await refused(keyed.call(Ops.accountGet, {}), ["unauthenticated"]);
  });

  test("no request without a credential gets anything", async () => {
    const anonymous = new T3CloudClient({ baseUrl: harness.url });
    for (const op of [Ops.accountGet, Ops.environmentsList, Ops.credentialsList, Ops.threadsList, Ops.connectionsList, Ops.usageGet, Ops.usageLimits, Ops.usageSetLimits]) {
      await refused(anonymous.call(op as typeof Ops.accountGet, {}), ["unauthenticated"]);
    }
    const forged = new T3CloudClient({ baseUrl: harness.url, bearer: "forged-token" });
    await refused(forged.call(Ops.accountGet, {}), ["unauthenticated"]);
    const forgedKey = new T3CloudClient({ baseUrl: harness.url, apiKey: "t3cloud_forged" });
    await refused(forgedKey.call(Ops.accountGet, {}), ["unauthenticated"]);
  });
});

describe("T3 keeps organizations apart", () => {
  test("Bob's shell has none of Alice's projects or threads", async () => {
    const shell = await bobRpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 1);
    const snapshot = (shell.chunks[0] as { snapshot: { projects: Array<{ id: string }>; threads: Array<{ id: string }> } }).snapshot;
    expect(snapshot.projects.map((project) => project.id)).not.toContain(aliceProject);
    expect(snapshot.threads).toEqual([]);
    const http = await fetch(`${harness.url}/api/orchestration/shell`, {
      headers: { authorization: `Bearer ${(await pair(harness, bob)).token}`, "x-t3-orchestration-protocol": "2" },
    });
    const body = (await http.json()) as { projects: Array<{ id: string }>; threads: unknown[] };
    expect(body.projects.map((project) => project.id)).not.toContain(aliceProject);
    expect(body.threads).toEqual([]);
  });

  test("Bob cannot call any thread method on Alice's thread", async () => {
    for (const [tag, fixture] of Object.entries(fixtures)) {
      if (!fixture || typeof fixture !== "object" || !("threadId" in fixture) || tag.startsWith("pullRequests.")) continue;
      const reply = await bobRpc.call(tag, { ...fixture, threadId: aliceThread });
      const failure = failureTag(reply);
      expect({ tag, refused: failure === "EnvironmentAuthorizationError" }).toEqual({ tag, refused: true });
    }
  }, 60_000);

  test("Bob cannot discover Alice's provider settings or refresh her project", async () => {
    const settings = await bobRpc.call("server.getSettings", {});
    expect(JSON.stringify(settings.exit?.value)).not.toContain(aliceProject);
    const catalog = await bobRpc.call("server.refreshProviders", { cwd: "/t3cloud/p/" + aliceProject });
    expect(failureTag(catalog)).toBe("EnvironmentAuthorizationError");
  });

  test("Bob does not see or change Alice's T3 Code settings", async () => {
    await aliceRpc.call("server.updateSettings", { patch: { branchNamePrefix: "alice-only" } });
    expect(JSON.stringify((await bobRpc.call("server.getSettings", {})).exit?.value)).not.toContain("alice-only");
    await bobRpc.call("server.updateSettings", {
      patch: { branchNamePrefix: "bob-only", projectSettingsOverrides: { [aliceProject]: { branchNamePrefix: "bob-only" } } },
    });
    const kept = (await aliceRpc.call("server.getSettings", {})).exit?.value;
    expect(kept).toMatchObject({ branchNamePrefix: "alice-only" });
    expect(JSON.stringify(kept)).not.toContain("bob-only");
  });

  test("Bob cannot reach Alice's workspace by path", async () => {
    for (const tag of ["server.refreshProviders", "projects.listEntries", "projects.readFile", "projects.writeFile", "vcs.listRefs", "subscribeVcsStatus", "review.getDiffPreview", "vcs.refreshBranch"]) {
      const fixture = (fixtures[tag] ?? {}) as Record<string, unknown>;
      const reply = await bobRpc.call(tag, { ...fixture, cwd: aliceWorktree, ...(typeof fixture.path === "string" ? { path: aliceWorktree } : {}) });
      expect({ tag, failure: failureTag(reply) }).toEqual({ tag, failure: "EnvironmentAuthorizationError" });
    }
  });

  test("Bob cannot get a link to a file in Alice's thread", async () => {
    for (const resource of [
      { _tag: "workspace-file", threadId: aliceThread, path: "README.md" },
      { _tag: "media-file", threadId: aliceThread, path: "README.md" },
      { _tag: "draft-workspace-file", cwd: aliceWorktree, path: "README.md" },
    ]) {
      const reply = await bobRpc.call("assets.createUrl", { resource });
      expect({ tag: resource._tag, failure: failureTag(reply) }).toEqual({ tag: resource._tag, failure: "EnvironmentAuthorizationError" });
    }
  });

  test("Bob cannot see, remove or send what Alice attached, or see it once it is in her thread", async () => {
    const { attachment } = await attach(harness, aliceRpc, Buffer.from("alice's notes"), { type: "file", name: "alice.txt", mimeType: "text/plain" });
    const resource = { _tag: "attachment", attachmentId: attachment.id };
    expect(failureTag(await bobRpc.call("assets.createUrl", { resource }))).toBe("AssetAttachmentNotFoundError");
    expect((await bobRpc.call("attachments.delete", { attachmentId: attachment.id })).exit?._tag).toBe("Success");
    expect((await aliceRpc.call("assets.createUrl", { resource })).exit?._tag).toBe("Success");
    const { projectId } = (await bobRpc.call("projects.ensureScratch", {})).exit!.value as { projectId: string };
    expect(projectId).not.toBe(((await aliceRpc.call("projects.ensureScratch", {})).exit!.value as { projectId: string }).projectId);
    const stolen = await bobRpc.call("orchestration.launchThread", { ...launchPayload(projectId), initialMessage: { text: "x", attachments: [attachment] } });
    expect(stolen.exit?.cause?.[0]?.error?.message).toContain("no longer on the server");
    const inThread = { _tag: "attachment", attachmentId: `${aliceThread}-${crypto.randomUUID()}` };
    expect(failureTag(await bobRpc.call("assets.createUrl", { resource: inThread }))).toBe("EnvironmentAuthorizationError");
    expect(failureTag(await aliceRpc.call("assets.createUrl", { resource: inThread }, 1, 30_000))).toBe("AssetAttachmentNotFoundError");
  }, 60_000);

  test("Bob cannot start a thread in Alice's project or take her thread id", async () => {
    const inProject = await bobRpc.call("orchestration.launchThread", launchPayload(aliceProject), 1, 30_000);
    expect(failureTag(inProject)).toBe("EnvironmentAuthorizationError");
    const bobEnvironment = await readyEnvironment(bob, "bob-app");
    const shell = await bobRpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 1);
    const bobProject = (shell.chunks[0] as { snapshot: { projects: Array<{ id: string; title: string }> } }).snapshot.projects.find(
      (project) => project.title === "bob-app",
    )!.id;
    expect(bobEnvironment.name).toBe("bob-app");
    const stolen = await bobRpc.call("orchestration.launchThread", launchPayload(bobProject, aliceThread), 1, 30_000);
    expect(failureTag(stolen)).toBe("EnvironmentAuthorizationError");
    expect((await alice.client.call(Ops.threadsGet, { id: aliceThread })).environmentName).toBe("alice-app");
  }, 90_000);

  test("Bob cannot see, change or run Alice's schedules, or hear of them", async () => {
    const fixture = fixtures["scheduledTasks.upsert"]!;
    const saved = await aliceRpc.call("scheduledTasks.upsert", {
      ...fixture, projectId: aliceProject, title: "alice-schedule", prompt: "alice-prompt", enabled: true, modelSelection: { instanceId: "codex", model: "gpt-5" },
    });
    const { id } = (saved.exit!.value as { task: { id: string } }).task;
    const bobHears = bobRpc.call("scheduledTasks.subscribe", {}, 2, 3000).catch(() => null);
    expect(JSON.stringify((await bobRpc.call("scheduledTasks.subscribe", {})).chunks)).not.toContain("alice-");
    for (const [tag, payload] of Object.entries({
      "scheduledTasks.setEnabled": { id, enabled: false },
      "scheduledTasks.runNow": { id },
      "scheduledTasks.upsert": { ...fixture, projectId: aliceProject },
    })) expect({ tag, failure: failureTag(await bobRpc.call(tag, payload)) }).toEqual({ tag, failure: "ScheduledTaskError" });
    const { projectId } = (await bobRpc.call("projects.ensureScratch", {})).exit!.value as { projectId: string };
    const intoHerThread = await bobRpc.call("scheduledTasks.upsert", { ...fixture, projectId, modelSelection: { instanceId: "codex", model: "gpt-5" }, threadId: aliceThread });
    expect(failureTag(intoHerThread)).toBe("ScheduledTaskError");
    expect((await bobRpc.call("scheduledTasks.delete", { id })).exit?._tag).toBe("Success");
    await aliceRpc.call("scheduledTasks.setEnabled", { id, enabled: false });
    expect(await bobHears).toBeNull();
    const kept = (await aliceRpc.call("scheduledTasks.subscribe", {})).chunks[0] as { tasks: unknown[] };
    expect(kept.tasks).toMatchObject([{ id, title: "alice-schedule", prompt: "alice-prompt", enabled: false, runCount: 0 }]);
    expect(JSON.stringify(await harness.t3cloud.services.db.$client`select * from scheduled_task`)).not.toContain("alice-");
  }, 60_000);

  test("Bob cannot see, change or receive Alice's phone notifications", async () => {
    const { notifications, services } = harness.t3cloud;
    await alice.client.call(Ops.notificationsTurnOn, { email: "alice@t3.example" });
    const off = { status: "off" as const, sentTo: null, code: null, expiresAt: null, problem: null };
    expect(await bob.client.call(Ops.notificationsGet, {})).toEqual(off);
    await bob.client.call(Ops.notificationsTurnOff, {});
    relay.approve(relay.latest(), "alice-t3");
    await notifications.checkRequests();
    expect(await alice.client.call(Ops.notificationsGet, {})).toMatchObject({ status: "on" });
    await refused(bob.client.call(Ops.notificationsTest, {}), ["precondition_failed"]);
    const teammate = { organizationId: aliceOrganization, userId: bob.userId };
    expect(await notifications.get(teammate)).toEqual(off);
    const { organization } = await bob.client.call(Ops.accountGet, {});
    const run = { title: "bob-thread", status: "failed", latestRunId: "run", latestRunCompletedAt: new Date(Date.now() + 1000).toISOString(), updatedAt: new Date().toISOString(), lineage: {} };
    for (const organizationId of [organization.id, aliceOrganization])
      notifications["hear"]({ organizationId, userId: bob.userId, threadId: crypto.randomUUID(), shell: run });
    await Bun.sleep(notifications.timing.hold + 500);
    expect(relay.delivered).toEqual([]);
    const stored = JSON.stringify(await services.db.$client`select * from phone_link`);
    for (const secret of ["alice@", "PRIVATE KEY", "cred_"]) expect(stored).not.toContain(secret);
    await alice.client.call(Ops.notificationsTurnOff, {});
  }, 60_000);

  test("Bob cannot read or change pull requests, issues or clones through Alice's project", async () => {
    const { github } = harness.t3cloud.fleet;
    const request = github["request" as never];
    const asked: string[] = [];
    Object.assign(github, { request: async (url: string) => (asked.push(url), Response.json({})) });
    await bob.client.call(Ops.credentialsSet, { name: "GITHUB_TOKEN", value: "ghp_bob_secret_value" });
    for (const [tag, policy] of Object.entries(METHODS)) {
      if (policy.policy !== "native" || policy.key === "global" || !/^(pullRequests|issues)\./.test(tag)) continue;
      const reply = await bobRpc.call(tag, { ...fixtures[tag], projectId: aliceProject });
      if (/\.(list|filterOptions)$/.test(tag)) expect({ tag, value: JSON.stringify(reply.exit?.value ?? null) }).not.toMatchObject({ value: expect.stringContaining(aliceProject) });
      else expect({ tag, failure: failureTag(reply) }).toMatchObject({ tag, failure: expect.stringMatching(/^(PullRequest|Issue)(Unavailable|Operation)Error$/) });
    }
    for (const tag of ["projectClone.cancel", "projectClone.retry"])
      expect((await bobRpc.call(tag, { projectId: aliceProject })).exit?.value).toEqual({ applied: false });
    expect(asked).toEqual([]);
    Object.assign(github, { request });
  }, 60_000);

  test("Bob cannot read Alice's thread over HTTP", async () => {
    const token = (await pair(harness, bob)).token;
    for (const suffix of ["", "/bounded", "/history", "/transcript"]) {
      const response = await fetch(`${harness.url}/api/orchestration/threads/${aliceThread}${suffix}`, {
        headers: { authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2" },
      });
      expect({ suffix, status: response.status }).toEqual({ suffix, status: 404 });
    }
  });

  test("Bob cannot read Alice's conversation while her thread sleeps, or mark it as read", async () => {
    await alice.client.call(Ops.threadsSleep, { id: aliceThread });
    const [{ shell: before }] = await harness.t3cloud.services.db.$client`select shell from thread where id = ${aliceThread}`;
    const visit = { type: "thread.visit", commandId: crypto.randomUUID(), threadId: aliceThread, visitedAt: new Date(Date.now() + 60_000).toISOString() };
    for (const [tag, payload] of [
      ["orchestration.subscribeThread", { threadId: aliceThread, requestCompletionMarker: true, acceptBoundedSnapshot: true }],
      ["orchestration.getThreadProjection", { threadId: aliceThread }],
      ["orchestration.dispatchCommand", visit],
      ["preview.list", { threadId: aliceThread }],
      ["subscribeWorktreeSetup", { threadId: aliceThread }],
      ["server.refreshProviders", { cwd: aliceWorktree }],
    ] as const)
      expect({ tag, failure: failureTag(await bobRpc.call(tag, payload)) }).toEqual({ tag, failure: "EnvironmentAuthorizationError" });
    const token = (await pair(harness, bob)).token;
    for (const suffix of ["", "/bounded", "/transcript"]) {
      const response = await fetch(`${harness.url}/api/orchestration/threads/${aliceThread}${suffix}`, {
        headers: { authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2" },
      });
      expect({ suffix, status: response.status }).toEqual({ suffix, status: 404 });
    }
    const [{ shell: after }] = await harness.t3cloud.services.db.$client`select shell from thread where id = ${aliceThread}`;
    expect(after).toEqual(before);
    expect((await alice.client.call(Ops.threadsGet, { id: aliceThread })).sandbox?.state).toBe("asleep");
  }, 60_000);

  test("Alice's shell events never reach Bob", async () => {
    const bobShell = bobRpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 3, 4000).catch(() => null);
    harness.t3cloud.fleet.shells.publish(aliceOrganization, {
      kind: "project.updated",
      project: { id: "leak", title: "leak", workspaceRoot: "/t3cloud/p/leak", defaultModelSelection: null, scripts: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    });
    expect(await bobShell).toBeNull();
  });
});

describe("secrets stay sealed", () => {
  test("credentials, secret variables, titles and tokens are encrypted at rest", async () => {
    const db = harness.t3cloud.services.db.$client;
    const dump = JSON.stringify([
      ...(await db`select * from credential`),
      ...(await db`select * from environment_variable`),
      ...(await db`select * from thread`),
      ...(await db`select * from sandbox`),
      ...(await db`select * from connection`),
      ...(await db`select * from pairing_token`),
      ...(await db`select * from sandbox_account`),
    ]);
    expect(dump).not.toContain("ghp_alice_secret_value");
    expect(dump).not.toContain("alice-superserve-key");
    expect(dump).not.toContain("alice-hidden-value");
    expect(dump).not.toContain("test thread");
    expect(dump).toContain("alice-plain");
  });

  test("the API never returns a secret's value", async () => {
    const environment = await alice.client.call(Ops.environmentsGet, { id: aliceEnvironment.id });
    expect(environment.variables.find((variable) => variable.name === "HIDDEN")?.value).toBeNull();
    expect(JSON.stringify(await alice.client.call(Ops.credentialsList, {}))).not.toContain("ghp_");
  });

  test("one organization's key cannot open another's data", async () => {
    const [aliceKey, bobKey] = await Promise.all([
      harness.t3cloud.services.keys.cipher(aliceOrganization),
      harness.t3cloud.services.keys.cipher((await bob.client.call(Ops.accountGet, {})).organization.id),
    ]);
    const sealed = aliceKey.seal("hello", "credential:X");
    expect(aliceKey.open(sealed, "credential:X")).toBe("hello");
    expect(() => bobKey.open(sealed, "credential:X")).toThrow();
    expect(() => aliceKey.open(sealed, "credential:Y")).toThrow();
  });

  test("the sandbox gets the secrets, and they leave no trace in the build's snapshot", async () => {
    const db = harness.t3cloud.services.db.$client;
    const [row] = await db`select root from sandbox where thread_id = ${aliceThread}`;
    const env = await Bun.file(`${row.root}/env`).text();
    expect(env).toContain("ghp_alice_secret_value");
    expect(env).toContain("alice-hidden-value");
    const leaked = Bun.spawnSync(["grep", "-rl", "alice-hidden-value", `${harness.config.localSandboxBase}/snapshots`]);
    expect(leaked.stdout.toString()).toBe("");
  }, 60_000);
});

describe("closed sign-up", () => {
  test("social sign-up requires a verified address on the deployment allowlist", async () => {
    const closed = await startHarness({
      T3CLOUD_ALLOWED_EMAILS: "owner@example.com",
      T3CLOUD_DEV_LOGIN: "0",
      T3CLOUD_SANDBOX: "e2b",
      GITHUB_CLIENT_ID: "test",
      GITHUB_CLIENT_SECRET: "test",
    });
    try {
      const { internalAdapter } = await closed.t3cloud.auth.$context;
      const source = { method: "oauth", oauth: { providerId: "github" } } as const;
      const owner = { email: "owner@example.com", name: "Owner", emailVerified: true };
      await expect(internalAdapter.createUser({ ...owner, email: "other@example.com" }, source)).rejects.toThrow(/closed/i);
      await expect(internalAdapter.createUser({ ...owner, emailVerified: false }, source)).rejects.toThrow(/closed/i);
      expect((await internalAdapter.createUser(owner, source)).email).toBe(owner.email);
    } finally {
      await closed.close();
    }
  }, 30_000);

  test("without an allowlist only the first person can sign up", async () => {
    const closed = await startHarness({ T3CLOUD_SIGNUP: "closed", T3CLOUD_SANDBOX: "e2b" });
    try {
      const first = await Promise.allSettled(["owner@example.com", "stranger@example.com", "other@example.com"].map((email) => closed.signUp(email)));
      expect(first.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      await expect(closed.signUp("late@example.com")).rejects.toThrow(/403|closed/i);
    } finally {
      await closed.close();
    }
  });

  test("an explicit allowlist protects the very first registration too", async () => {
    const closed = await startHarness({ T3CLOUD_SIGNUP: "closed", T3CLOUD_ALLOWED_EMAILS: "Owner@example.com, friend@example.com" });
    try {
      await expect(closed.signUp("stranger@example.com")).rejects.toThrow(/403|closed/i);
      await closed.signUp("owner@example.com");
      await expect(closed.signUp("stranger@example.com")).rejects.toThrow(/403|closed/i);
      const friend = await closed.signUp("friend@example.com");
      expect((await friend.client.call(Ops.environmentsList, {})).map((environment) => environment.name)).toEqual(["default"]);
      const fallback = (await friend.client.call(Ops.environmentsList, {}))[0]!;
      expect(fallback.build).not.toBeNull();
    } finally {
      await closed.close();
    }
  }, 60_000);
});

describe("password sign-in", () => {
  test("only the allowlist can create an account, and a reset replaces the password and ends its sessions", async () => {
    const deployed = await startHarness({
      T3CLOUD_DEV_LOGIN: "0",
      T3CLOUD_PASSWORD_LOGIN: "1",
      T3CLOUD_ALLOWED_EMAILS: "Owner@example.com, friend@example.com",
      T3CLOUD_SANDBOX: "e2b",
    });
    const signIn = (email: string, password: string) => fetch(`${deployed.url}/t3cloud/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: deployed.url },
      body: JSON.stringify({ email, password }),
    });
    try {
      await expect(deployed.signUp("stranger@example.com")).rejects.toThrow(/403.*closed/i);
      const owner = await deployed.signUp("owner@example.com");
      await expect(deployed.signUp("owner@example.com")).rejects.toThrow(/sign-up failed/);
      expect((await owner.client.call(Ops.environmentsList, {})).map((environment) => environment.name)).toEqual(["default"]);
      const { internalAdapter } = await deployed.t3cloud.auth.$context;
      await expect(internalAdapter.createUser(
        { email: "friend@example.com", name: "Friend", emailVerified: false },
        { method: "oauth", oauth: { providerId: "github" } },
      )).rejects.toThrow(/closed/i);

      const { key } = await owner.client.call(Ops.apiKeysCreate, { name: "script" });
      const script = new T3CloudClient({ baseUrl: deployed.url, apiKey: key });
      await script.call(Ops.environmentsList, {});
      const { token } = await pair(deployed, owner);
      const session = () => fetch(`${deployed.url}/api/auth/session`, { headers: { authorization: `Bearer ${token}` } }).then((response) => response.json());
      expect(await session()).toMatchObject({ authenticated: true });

      const { db } = deployed.t3cloud.services;
      expect(await resetPassword(deployed.t3cloud.auth, db, "nobody@example.com")).toBeNull();
      const replacement = await resetPassword(deployed.t3cloud.auth, db, "Owner@example.com");
      await expect(script.call(Ops.environmentsList, {})).rejects.toThrow();
      expect(await session()).toMatchObject({ authenticated: false });
      await expect(owner.client.call(Ops.environmentsList, {})).rejects.toThrow();
      expect((await signIn("owner@example.com", "correct-horse-battery")).status).toBe(401);
      expect((await signIn("owner@example.com", replacement!)).status).toBe(200);
    } finally {
      await deployed.close();
    }
  }, 30_000);
});

describe("password sign-in limits", () => {
  const start = (overrides: Record<string, string> = {}) => startHarness({
    T3CLOUD_DEV_LOGIN: "0", T3CLOUD_PASSWORD_LOGIN: "1", T3CLOUD_ALLOWED_EMAILS: "owner@example.com", T3CLOUD_SANDBOX: "e2b", ...overrides,
  });
  const guesses = async (deployed: Harness, headers: (attempt: number) => Record<string, string>) => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await fetch(`${deployed.url}/t3cloud/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: deployed.url, ...headers(attempt) },
        body: JSON.stringify({ email: "owner@example.com", password: "wrong-password" }),
      });
      statuses.push(response.status);
    }
    return statuses;
  };

  test("guessing is slowed down, whatever address the client claims", async () => {
    const deployed = await start();
    try {
      const claimed = (attempt: number) => Object.fromEntries(["x-forwarded-for", "x-real-ip", "x-t3cloud-client-ip"].map((name) => [name, `203.0.113.${attempt}`]));
      expect((await guesses(deployed, claimed)).slice(3)).toEqual([429, 429]);
    } finally {
      await deployed.close();
    }
  }, 30_000);

  test("behind a proxy each address has its own limit", async () => {
    const deployed = await start({ T3CLOUD_CLIENT_IP_HEADER: "x-real-ip" });
    try {
      expect(await guesses(deployed, () => ({ "x-real-ip": "203.0.113.1" }))).toEqual([401, 401, 401, 429, 429]);
      expect((await guesses(deployed, () => ({ "x-real-ip": "203.0.113.2" })))[0]).toBe(401);
    } finally {
      await deployed.close();
    }
  }, 30_000);
});

describe("another machine's link", () => {
  const reads = ["t3_thread_read", "t3_thread_wait", "t3_thread_configure"];
  const writes = ["t3_thread_send", "t3_thread_interrupt", "t3_thread_organize", "t3_thread_update", "t3_pending_request"];

  test("reaches nothing of another person", async () => {
    const bobs = await link(harness, bob);
    for (const tool of [...reads, ...writes])
      expect({ tool, answer: (await bobs.call(tool, { threadId: aliceThread, message: "x" })).value })
        .toEqual({ tool, answer: { code: "thread_not_found", message: `Thread ${aliceThread} is no longer available.` } });
    expect(await bobs.refusal("t3_project_read", { projectId: aliceProject })).toBe("invalid_request");
    expect(await bobs.refusal("t3_thread_launch", { projectId: aliceProject, title: "x" })).toBe("invalid_request");
    const source = { environmentId: "e", threadId: "t", handoffId: "h" };
    expect(await bobs.refusal("t3_thread_import", { source, projectId: aliceProject, title: "x", messages: [] })).toBe("thread_not_found");
    expect(JSON.stringify([(await bobs.call("t3_project_list")).value, (await bobs.call("t3_thread_list")).value])).not.toContain("alice");
    expect((await bobs.call("t3_thread_list")).value.total).toBe(0);
  });

  test("cannot use what another link uploaded", async () => {
    const [alices, bobs] = [await link(harness, alice), await link(harness, bob)];
    const { value } = await alices.call("t3_attachment_prepare_upload", { upload: { type: "file", mimeType: "application/x-git-bundle", sizeBytes: 4 } });
    expect((await fetch(`${harness.url}${value.relativeUrl}`, { method: "POST", body: "work" })).status).toBe(204);
    const bobProject = (await bobs.call("t3_project_list")).value.projects[0].id;
    const stolen = await bobs.call("t3_thread_import", {
      source: { environmentId: "e", threadId: "t", handoffId: "h" }, projectId: bobProject, title: "x", messages: [],
      bundle: { attachmentId: value.attachmentId, branch: null, tip: "a".repeat(40), snapshot: "b".repeat(40) },
    });
    expect(stolen.value.message).toBe("Only the caller that prepared a pending upload can import it.");
    await bobs.call("t3_attachment_discard", { attachmentId: value.attachmentId });
  });

  test("changes nothing when it is read-only, and only its own threads below full access", async () => {
    const [readOnly, limited, full] = [await link(harness, alice, "read-only"), await link(harness, alice, "auto"), await link(harness, alice)];
    for (const linked of [readOnly, limited]) {
      expect((await linked.call("t3_thread_read", { threadId: aliceThread })).ok).toBe(true);
      for (const tool of writes)
        expect({ tool, code: await linked.refusal(tool, { threadId: aliceThread, message: "x" }) }).toEqual({ tool, code: "capability_denied" });
      expect(await linked.refusal("t3_thread_configure", { threadId: aliceThread, modelSelection: { instanceId: "codex", model: "x" } })).toBe("capability_denied");
    }
    for (const tool of ["t3_thread_launch", "t3_thread_import", "t3_attachment_prepare_upload", "t3_attachment_discard"])
      expect({ tool, code: await readOnly.refusal(tool) }).toEqual({ tool, code: "capability_denied" });
    expect((await full.call("t3_thread_update", { threadId: aliceThread, action: "rename", title: "renamed over a link" })).ok).toBe(true);
    const own = await limited.call("t3_thread_launch", { projectId: aliceProject, title: "started here", modelSelection: { instanceId: "codex", model: "gpt-5" } });
    expect(own.ok).toBe(true);
    expect((await limited.call("t3_thread_update", { threadId: own.value.threadId, action: "rename", title: "mine" })).ok).toBe(true);
    await alice.client.call(Ops.threadsDelete, { id: own.value.threadId });
  }, 90_000);

  test("ends when its connection is revoked, and nobody else can revoke it", async () => {
    const linked = await link(harness, alice);
    const ids = new Set((await alice.client.call(Ops.connectionsList, {})).map(({ id }) => id));
    const newest = await link(harness, alice);
    const { id } = (await alice.client.call(Ops.connectionsList, {})).find((connection) => !ids.has(connection.id))!;
    await refused(bob.client.call(Ops.connectionsRevoke, { id }));
    expect((await newest.call("t3_project_list")).ok).toBe(true);
    await alice.client.call(Ops.connectionsRevoke, { id });
    expect((await newest.post({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    expect((await linked.call("t3_project_list")).ok).toBe(true);
    const clientToken = (await pair(harness, alice)).token;
    for (const token of [clientToken, linked.token]) await fetch(`${harness.url}/oauth/mcp/revoke`, { method: "POST", body: new URLSearchParams({ token }) });
    expect((await linked.post({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    const session = await fetch(`${harness.url}/api/auth/session`, { headers: { authorization: `Bearer ${clientToken}` } });
    expect(((await session.json()) as { authenticated: boolean }).authenticated).toBe(true);
  });
});

describe("from the review", () => {
  test("another site cannot drive the API with someone's cookie", async () => {
    const attempt = (headers: Record<string, string>) =>
      fetch(`${harness.url}/t3cloud/v1/credentials`, {
        method: "POST",
        headers: { cookie: alice.cookie, ...headers },
        body: JSON.stringify({ name: "GITHUB_TOKEN", value: "planted" }),
      });
    expect((await attempt({ "content-type": "text/plain", origin: "https://evil.example" })).status).toBe(403);
    expect((await attempt({ "content-type": "application/json", origin: "https://evil.example" })).status).toBe(403);
    expect((await attempt({ "content-type": "text/plain" })).status).toBe(403);
    expect((await attempt({ "content-type": "text/plain", origin: harness.url })).status).toBe(400);
    expect((await attempt({ "content-type": "application/json", origin: harness.url })).status).toBe(200);
    await alice.client.call(Ops.credentialsDelete, { name: "GITHUB_TOKEN" });
  });

  test("Better Auth's organization endpoints are closed", async () => {
    for (const path of ["invite-member", "accept-invitation", "remove-member", "create", "update-member-role", "list"]) {
      const response = await fetch(`${harness.url}/t3cloud/auth/organization/${path}`, {
        method: "POST",
        headers: { cookie: alice.cookie, origin: harness.url, "content-type": "application/json" },
        body: JSON.stringify({ email: "bob@example.com", role: "member", organizationId: aliceOrganization }),
      });
      expect({ path, status: response.status }).toEqual({ path, status: 403 });
    }
  });

  test("a member removed from an organization loses an open T3 socket's access", async () => {
    const { SQL } = await import("bun");
    const carol = await harness.signUp("carol@example.com");
    const carolRpc = await openRpc(harness, (await pair(harness, carol)).token);
    const before = await carolRpc.call("server.getConfig", {});
    expect(before.exit?._tag).toBe("Success");
    const sql = new SQL(harness.config.databaseUrl);
    await sql`delete from member where user_id = ${carol.userId}`;
    await sql.close();
    setSystemTime(new Date(Date.now() + 16_000));
    try {
      expect(failureTag(await carolRpc.call("server.getConfig", {}))).toBe("EnvironmentAuthorizationError");
      expect(failureTag(await carolRpc.call("orchestration.launchThread", launchPayload(aliceProject), 1, 30_000))).toBe(
        "EnvironmentAuthorizationError",
      );
    } finally {
      setSystemTime();
    }
    carolRpc.close();
  }, 60_000);
});
