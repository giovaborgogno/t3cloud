import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Ops from "@t3cloud/contract";
import payloads from "./fixtures/t3-payloads.json" with { type: "json" };
import { startMcpOAuth } from "./fixtures/mcp-oauth.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

type Listed = { enabled: boolean; servers: Array<{ name: string; summary: string; signIn: string; unavailable?: string }> };
type McpSettings = { mcpServers: Record<string, { enabled: boolean; transport: Record<string, any> }> };

const provider = startMcpOAuth();
let harness: Harness;
let alice: Member;
let bob: Member;
let rpc: RawRpc;
let bobRpc: RawRpc;
let project: string;
let threadId: string;

const http = (url: string, headers: unknown[] = []) => ({ enabled: true, transport: { type: "http", url, headers } });
const command = { enabled: true, transport: { type: "stdio", command: "npx", args: ["-y", "files-mcp"], env: [{ name: "FILES_KEY", value: "files-private-key", sensitive: true }, { name: "MODE", value: "fast", sensitive: false }] } };

const answer = async <T>(tag: string, payload: unknown, from = rpc) => {
  const reply = await from.call(tag, payload, 1, 60_000);
  if (reply.exit?._tag !== "Success") throw new Error(`${tag}: ${JSON.stringify(reply.exit)}`);
  return reply.exit.value as T;
};
const listed = async (payload = {}) => Object.fromEntries((await answer<Listed>("mcpGateway.servers", payload)).servers.map((server) => [server.name, server]));
const save = (patch: unknown, from = rpc) => answer<McpSettings>("server.updateSettings", { patch }, from);
const signIn = async (payload: { server: string; projectId?: string }) => {
  const { authorizationUrl } = await answer<{ authorizationUrl: string }>("mcpGateway.signIn.start", payload);
  return answer("mcpGateway.signIn.complete", { ...payload, callbackUrl: provider.approve(authorizationUrl) });
};
const sandboxT3 = async <T>(tag: string, payload = {}) => {
  const client = await harness.t3cloud.fleet.clientFor(threadId);
  return Effect.runPromise(client[tag]!(payload) as Effect.Effect<T>);
};
const secretsDir = async () => {
  const [row] = await harness.t3cloud.services.db.$client`select root from sandbox where thread_id = ${threadId}`;
  return join(row.root, "home/userdata/secrets");
};
const grants = async () => {
  const dir = await secretsDir();
  return readdirSync(dir).filter((name) => name.startsWith("mcp-client-oauth-")).map((name) => ({ path: join(dir, name), text: readFileSync(join(dir, name), "utf8") }));
};

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open" });
  alice = await harness.signUp("alice@example.com");
  bob = await harness.signUp("bob@example.com");
  rpc = await openRpc(harness, (await pair(harness, alice)).token);
  bobRpc = await openRpc(harness, (await pair(harness, bob)).token);
  await readyEnvironment(alice, "app", { providers: ["codex"] });
  const shell = await rpc.call("orchestration.subscribeShell", (payloads as Record<string, unknown>)["orchestration.subscribeShell"], 1);
  project = (shell.chunks[0] as { snapshot: { projects: Array<{ id: string; title: string }> } }).snapshot.projects.find(({ title }) => title === "app")!.id;
}, 120_000);

afterAll(async () => {
  rpc?.close();
  bobRpc?.close();
  await harness?.close();
  provider.stop();
}, 60_000);

describe("MCP servers from T3 Code", () => {
  test("their keys are saved sealed, and T3 Code never gets them back", async () => {
    const saved = await save({ mcpServers: { files: command, keyed: http(provider.plainUrl, [{ name: "X-Key", value: "keyed-private-key", sensitive: true }]) } });
    expect(JSON.stringify(saved)).not.toContain("private-key");
    expect(saved.mcpServers.files!.transport.env).toEqual([
      { name: "FILES_KEY", value: "", sensitive: true, valueRedacted: true }, { name: "MODE", value: "fast", sensitive: false },
    ]);
    const [row] = await harness.t3cloud.services.db.$client`select settings from t3_settings`;
    expect(row.settings).not.toContain("files-mcp");
  });

  test("a key sent back hidden is kept, also after a rename, and in a project", async () => {
    const { files } = (await answer<McpSettings>("server.getSettings", {})).mcpServers;
    const renamed = structuredClone(files!);
    renamed.transport.env[0] = { ...renamed.transport.env[0], name: "DOCS_KEY", storedAs: { server: "files", variable: "FILES_KEY" } };
    await save({ mcpServers: { files: null, docs: renamed } });
    await save({ setProjectMcpServer: { projectId: project, name: "own", server: http(provider.plainUrl, [{ name: "X-Key", value: "own-private-key", sensitive: true }]) } });
    const overrides = (await answer<any>("server.getSettings", {})).projectSettingsOverrides[project];
    expect(JSON.stringify(overrides)).not.toContain("private-key");
    await save({ projectSettingsOverrides: { [project]: { ...overrides, branchNamePrefix: "here" } } });
    const owner = { organizationId: (await alice.client.call(Ops.accountGet, {})).organization.id, userId: alice.userId };
    const settings = await harness.t3cloud.fleet.settings.read(owner);
    expect(settings.mcpServers).toMatchObject({ docs: { transport: { env: [{ name: "DOCS_KEY", value: "files-private-key" }, {}] } } });
    expect(settings.mcpServers).not.toHaveProperty("files");
    expect(settings.projectSettingsOverrides).toMatchObject({ [project]: { mcpServers: { own: { transport: { headers: [{ value: "own-private-key" }] } } } } });
  });

  test("a server that takes a sign-in is signed in from T3 Code", async () => {
    await save({ mcpServers: { tracker: http(provider.url), plain: http("http://mcp.example.com/mcp"), off: { ...http(provider.url), enabled: false } } });
    expect(await listed()).toMatchObject({
      docs: { signIn: "no-sign-in", unavailable: "runs-locally", summary: "npx -y files-mcp" },
      keyed: { signIn: "no-sign-in" },
      tracker: { signIn: "signed-out", summary: provider.url },
      plain: { signIn: "no-sign-in", unavailable: "insecure-address" },
      off: { signIn: "signed-out", unavailable: "turned-off" },
    });
    expect(Object.keys(await listed({ projectId: project }))).toEqual(["own"]);
    const { authorizationUrl } = await answer<{ authorizationUrl: string }>("mcpGateway.signIn.start", { server: "tracker" });
    expect(Object.fromEntries(new URL(authorizationUrl).searchParams)).toMatchObject({ response_type: "code", code_challenge_method: "S256", resource: provider.url, scope: "read" });
    const callbackUrl = provider.approve(authorizationUrl);
    for (const wrong of ["nonsense", callbackUrl.replace(/state=[^&]*/, "state=other"), callbackUrl.replace("127.0.0.1", "evil.example"), callbackUrl.replace(/&iss=.*/, ""), callbackUrl.replace(/&iss=.*/, "&iss=https%3A%2F%2Fevil.example")])
      expect(failureTag(await rpc.call("mcpGateway.signIn.complete", { server: "tracker", callbackUrl: wrong }))).toBe("ProviderMcpSignInError");
    await answer("mcpGateway.signIn.complete", { server: "tracker", callbackUrl });
    expect((await listed()).tracker!.signIn).toBe("signed-in");
    expect(failureTag(await rpc.call("mcpGateway.signIn.complete", { server: "tracker", callbackUrl }))).toBe("ProviderMcpSignInError");
    for (const server of ["docs", "keyed", "nothing"])
      expect(failureTag(await rpc.call("mcpGateway.signIn.start", { server }))).toBe("ProviderMcpSignInError");
    const rows = await harness.t3cloud.services.db.$client`select * from mcp_grant`;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/access-token|refresh-secret|tracker/);
  }, 60_000);

  test("a thread gets the servers, with a token for the signed-in one and never its refresh token", async () => {
    threadId = crypto.randomUUID();
    await answer("orchestration.launchThread", launchPayload(project, threadId));
    const inside = await sandboxT3<McpSettings>("server.getSettings");
    expect(Object.keys(inside.mcpServers).sort()).toEqual(["docs", "keyed", "off", "own", "plain", "t3cloud", "tracker"]);
    expect(inside.mcpServers.tracker!.transport.oauth).toMatchObject({ clientId: "client-1" });
    const seen = (await sandboxT3<Listed>("mcpGateway.servers")).servers;
    expect(seen.find(({ name }) => name === "tracker")!.signIn).toBe("signed-in");
    const [grant, ...others] = await grants();
    expect(others).toEqual([]);
    expect(statSync(grant!.path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(grant!.text)).toMatchObject({ accessToken: "access-token-1", url: provider.url });
    expect(grant!.text).not.toContain("refresh");
    const values = readdirSync(await secretsDir()).filter((name) => name.startsWith("mcp-env-")).map(async (name) => readFileSync(join(await secretsDir(), name), "utf8"));
    expect((await Promise.all(values)).sort()).toEqual([
      expect.stringMatching(/^Bearer t3cloud_thread_/), "files-private-key", "keyed-private-key", "own-private-key",
    ]);
  }, 120_000);

  test("a token about to expire is renewed on wake, and the thread takes the new one", async () => {
    provider.state.lifetime = 0;
    await signIn({ server: "tracker" });
    provider.state.lifetime = 3600;
    await alice.client.call(Ops.threadsSleep, { id: threadId });
    const before = provider.state.refreshes;
    setSystemTime(Date.now() + 31_000);
    expect((await sandboxT3<Listed>("mcpGateway.servers")).servers.find(({ name }) => name === "tracker")!.signIn).toBe("signed-in");
    setSystemTime();
    expect(provider.state.refreshes).toBe(before + 1);
    expect(JSON.parse((await grants())[0]!.text).accessToken).toBe(`access-token-${provider.state.issued}`);
  }, 120_000);

  test("signing in from a thread signs in every thread", async () => {
    await answer("mcpGateway.signOut", { server: "tracker" });
    expect(await grants()).toEqual([]);
    expect((await listed()).tracker!.signIn).toBe("signed-out");
    const target = { threadId, providerThreadId: "provider-thread-1", server: "tracker" };
    const started = await answer<{ authorizationUrl: string; signedInAt: null }>("provider.mcpSignIn.start", target);
    expect(started.signedInAt).toBeNull();
    await answer("provider.mcpSignIn.complete", { ...target, callbackUrl: provider.approve(started.authorizationUrl) });
    expect((await listed()).tracker!.signIn).toBe("signed-in");
    expect(await grants()).toHaveLength(1);
  }, 60_000);

  test("a removed server leaves the threads, and one an agent added in its own thread stays", async () => {
    await sandboxT3("server.updateSettings", { patch: { mcpServers: { agents: http("https://agents.example/mcp") } } });
    writeFileSync(join(await secretsDir(), "mcp-client-oauth-theirs.bin"), "{}");
    await alice.client.call(Ops.threadsSleep, { id: threadId });
    await save({ mcpServers: { tracker: null, plain: null, off: null }, dismissedMcpSignIns: ["keyed"] });
    expect(await harness.t3cloud.services.db.$client`select id from mcp_grant`).toHaveLength(0);
    const inside = await sandboxT3<McpSettings & { dismissedMcpSignIns: string[] }>("server.getSettings");
    expect(Object.keys(inside.mcpServers).sort()).toEqual(["agents", "docs", "keyed", "own", "t3cloud"]);
    expect(inside.dismissedMcpSignIns).toEqual(["keyed"]);
    expect((await grants()).map(({ path }) => path.split("/").at(-1))).toEqual(["mcp-client-oauth-theirs.bin"]);
    await save({ mcpServers: { docs: null } });
    await until(async () => Object.keys((await sandboxT3<McpSettings>("server.getSettings")).mcpServers).sort(), (names) => !names.includes("docs"));
  }, 120_000);

  test("two entries at one address share a sign-in until the last one goes", async () => {
    await save({ mcpServers: { shared: http(provider.url) }, setProjectMcpServer: { projectId: project, name: "shared", server: http(provider.url) } });
    await signIn({ server: "shared", projectId: project });
    expect((await listed()).shared!.signIn).toBe("signed-in");
    await answer("mcpGateway.signOut", { server: "shared", projectId: project, removingFrom: project });
    expect((await listed()).shared!.signIn).toBe("signed-in");
    await save({ removeProjectMcpServer: { projectId: project, name: "shared" } });
    await answer("mcpGateway.signOut", { server: "shared", removingFrom: null });
    expect((await listed()).shared!.signIn).toBe("signed-out");
  }, 60_000);

  test("an unreachable sign-in server keeps the sign-in, and a refused one ends it", async () => {
    provider.state.lifetime = 60;
    await signIn({ server: "shared" });
    provider.state.lifetime = 3600;
    const owner = { organizationId: (await alice.client.call(Ops.accountGet, {})).organization.id, userId: alice.userId };
    const server = { name: "shared", transport: http(provider.url).transport } as never;
    setSystemTime(Date.now() + 61_000);
    provider.state.down = true;
    await until(() => harness.t3cloud.fleet.mcp.lease(owner, server).then(() => "kept", () => "failed"), (result) => result === "failed");
    expect((await listed()).shared!.signIn).toBe("signed-in");
    provider.state.down = false;
    provider.state.refuse = true;
    expect(await harness.t3cloud.fleet.mcp.lease(owner, server)).toBeNull();
    setSystemTime();
    provider.state.refuse = false;
    expect((await listed()).shared!.signIn).toBe("signed-out");
  }, 60_000);

  test("Bob sees none of it and cannot sign in through Alice's thread", async () => {
    expect((await answer<Listed>("mcpGateway.servers", {}, bobRpc)).servers).toEqual([]);
    expect((await answer<Listed>("mcpGateway.servers", { projectId: project }, bobRpc)).servers).toEqual([]);
    expect(failureTag(await bobRpc.call("mcpGateway.signIn.start", { server: "shared" }))).toBe("ProviderMcpSignInError");
    await save({ mcpServers: { shared: http(provider.url) } }, bobRpc);
    await signIn({ server: "shared" });
    expect((await answer<Listed>("mcpGateway.servers", {}, bobRpc)).servers).toMatchObject([{ name: "shared", signIn: "signed-out" }]);
    for (const tag of ["provider.mcpSignIn.start", "provider.mcpSignIn.complete"])
      expect(failureTag(await bobRpc.call(tag, { threadId, providerThreadId: "x", server: "shared", callbackUrl: "http://127.0.0.1:1/callback" }))).toBe("EnvironmentAuthorizationError");
    await answer("mcpGateway.signOut", { server: "shared" }, bobRpc);
    expect((await listed()).shared!.signIn).toBe("signed-in");
  }, 60_000);

  test("T3 Code still cannot change the agents along with a server", async () => {
    for (const patch of [
      { mcpServers: {}, providerInstances: {} },
      { mcpServers: {}, secretProviders: {} },
      { setProjectMcpServer: { projectId: project, name: "x", server: http(provider.url) }, usageLimitSources: {} },
    ]) expect(failureTag(await rpc.call("server.updateSettings", { patch }))).toBe("EnvironmentAuthorizationError");
    expect(existsSync(await secretsDir())).toBe(true);
  });
});
