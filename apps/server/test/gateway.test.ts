import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Ops from "@t3cloud/contract";
import { currentMethods, currentRoutes } from "../../../scripts/t3-inventory.ts";
import routes from "../src/gateway/http-routes.json" with { type: "json" };
import { METHODS } from "../src/gateway/rpc.ts";
import payloads from "./fixtures/t3-payloads.json" with { type: "json" };
import { approve, link, postJson, register } from "./fixtures/link.ts";
import { startRelay, type FakeRelay } from "./fixtures/relay.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { RawRpc, failureTag } from "./rpc.ts";
import { attach, decodes, launchPayload, openRpc, pair, readyEnvironment, ticket, whenReady } from "./t3.ts";

const fixtures = payloads as Record<string, unknown>;

let harness: Harness;
let relay: FakeRelay;
let alice: Member;
let token: string;
let rpc: RawRpc;

beforeAll(async () => {
  relay = startRelay();
  harness = await startHarness({ T3CLOUD_T3_CONNECT_URL: relay.url });
  alice = await harness.signUp("alice@example.com");
  token = (await pair(harness, alice)).token;
  rpc = await openRpc(harness, token);
});

afterAll(async () => {
  rpc?.close();
  await harness?.close();
  relay?.stop();
}, 60_000);

describe("inventory", () => {
  test("every T3 RPC method has a policy, with the shape the contracts give it", () => {
    const live = currentMethods();
    expect(Object.keys(METHODS).sort()).toEqual(Object.keys(live).sort());
    for (const [tag, shape] of Object.entries(live)) {
      expect({ tag, key: METHODS[tag]!.key, stream: METHODS[tag]!.stream }).toEqual({ tag, ...shape });
    }
  });

  test("every T3 HTTP route has a policy", async () => {
    expect(Object.keys(routes).sort()).toEqual(await currentRoutes());
  });

  test("static answers decode with T3's own schemas", () => {
    for (const [tag, policy] of Object.entries(METHODS)) {
      if (policy.policy !== "static") continue;
      if (policy.stream) for (const item of policy.items ?? []) decodes(tag, item);
      else decodes(tag, policy.answer ?? null);
    }
  });
});

describe("T3 auth", () => {
  test("the descriptor is public and speaks protocol 2", async () => {
    const response = await fetch(`${harness.url}/.well-known/t3/environment`);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await response.json()) as { orchestrationProtocolVersion: number };
    expect(body.orchestrationProtocolVersion).toBe(2);
  });

  test("a pairing code works once", async () => {
    const { code } = await pair(harness, alice);
    const again = await fetch(`${harness.url}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: code,
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      }),
    });
    expect(again.status).toBe(401);
    expect(((await again.json()) as { reason: string }).reason).toBe("invalid_credential");
  });

  test("an unknown code, a wrong grant and an expired code are refused", async () => {
    const bad = await fetch(`${harness.url}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: "nope",
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      }),
    });
    expect(bad.status).toBe(401);
    const wrongGrant = await fetch(`${harness.url}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "password", subject_token: "x" }),
    });
    expect(wrongGrant.status).toBe(400);
  });

  test("session answers 200 either way", async () => {
    const anonymous = await fetch(`${harness.url}/api/auth/session`);
    expect(anonymous.status).toBe(200);
    expect(((await anonymous.json()) as { authenticated: boolean }).authenticated).toBe(false);
    const signedIn = await fetch(`${harness.url}/api/auth/session`, { headers: { authorization: `Bearer ${token}` } });
    const body = (await signedIn.json()) as { authenticated: boolean; permissions: string[] };
    expect(body.authenticated).toBe(true);
    expect(body.permissions).toContain("orchestration:operate");
    expect(body.permissions).toContain("settings:write");
    expect(body.permissions).toContain("providers:manage");
    expect(body.permissions).not.toContain("access:write");
  });

  test("a t3cloud session token is not a T3 token", async () => {
    const response = await fetch(`${harness.url}/api/auth/session`, { headers: { authorization: `Bearer ${alice.bearer}` } });
    expect(((await response.json()) as { authenticated: boolean }).authenticated).toBe(false);
  });

  test("tickets need a bearer and are single-use", async () => {
    const missing = await fetch(`${harness.url}/api/auth/websocket-ticket/rpc`, { method: "POST" });
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as { reason: string }).reason).toBe("missing_credential");
    const wrong = await fetch(`${harness.url}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization: "Bearer nope" } });
    expect(wrong.status).toBe(401);
    const { body } = await ticket(harness, token);
    const url = `${harness.url.replace("http", "ws")}/ws?wsTicket=${body.ticket}&orchestrationProtocol=2`;
    const first = await RawRpc.open(url);
    first.close();
    await expect(RawRpc.open(url)).rejects.toThrow();
  });

  test("the socket refuses other protocols and no credential", async () => {
    const wrongProtocol = await fetch(`${harness.url}/ws?orchestrationProtocol=1`, { headers: { authorization: `Bearer ${token}` } });
    expect(wrongProtocol.status).toBe(426);
    const anonymous = await fetch(`${harness.url}/ws?orchestrationProtocol=2`);
    expect(anonymous.status).toBe(401);
    await expect(RawRpc.open(`${harness.url.replace("http", "ws")}/ws?orchestrationProtocol=2`)).rejects.toThrow();
  });

  test("a bearer on the upgrade works, as mobile sends it", async () => {
    const socket = await RawRpc.open(`${harness.url.replace("http", "ws")}/ws?orchestrationProtocol=2`, {
      authorization: `Bearer ${token}`,
    });
    const reply = await socket.call("server.probe", {});
    expect(reply.exit?._tag).toBe("Success");
    socket.close();
  });

  test("revoking a connection closes its sockets and kills its token", async () => {
    const paired = await pair(harness, alice);
    const socket = await openRpc(harness, paired.token);
    const connections = await alice.client.call(Ops.connectionsList, {});
    const mine = connections.find((connection) => connection.clientLabel === "test" && connection.lastSeenAt !== null);
    expect(mine).toBeDefined();
    for (const connection of connections) {
      const session = await fetch(`${harness.url}/api/auth/session`, { headers: { authorization: `Bearer ${paired.token}` } });
      const body = (await session.json()) as { sessionId?: string };
      if (body.sessionId === connection.id) await alice.client.call(Ops.connectionsRevoke, { id: connection.id });
    }
    const closed = await Promise.race([socket.closed, Bun.sleep(5000).then(() => null)]);
    expect(closed).not.toBeNull();
    const after = await fetch(`${harness.url}/api/auth/session`, { headers: { authorization: `Bearer ${paired.token}` } });
    expect(((await after.json()) as { authenticated: boolean }).authenticated).toBe(false);
  });

  test("every denied HTTP route refuses, with or without a token", async () => {
    for (const [route, policy] of Object.entries(routes)) {
      if (policy !== "deny") continue;
      const [method, path] = route.split(" ") as [string, string];
      const concrete = path.replace(/:(\w+)/g, "x");
      for (const headers of [{}, { authorization: `Bearer ${token}` }] as Record<string, string>[]) {
        const response = await fetch(`${harness.url}${concrete}`, {
          method,
          headers: { ...headers, "content-type": "application/json" },
          body: method === "GET" ? undefined : "{}",
        });
        expect({ route, ok: response.ok }).toEqual({ route, ok: false });
        expect([401, 403, 404, 405]).toContain(response.status);
      }
    }
  });

  test("the pull request diff route needs a session and answers with T3's errors", async () => {
    const ask = (headers: Record<string, string>) => fetch(`${harness.url}/api/pull-requests/diff`, {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ projectId: crypto.randomUUID(), repository: "octo/demo", number: 7 }),
    });
    expect((await ask({})).status).toBe(401);
    const refused = await ask({ authorization: `Bearer ${token}` });
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ _tag: "PullRequestUnavailableError", reason: "repository-without-project" });
  });

  test("t3cloud's own UI paths do not leak into T3's", async () => {
    const response = await fetch(`${harness.url}/api/anything-else`, { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(404);
  });
});

describe("RPC policies", () => {
  test("every denied method fails with EnvironmentAuthorizationError", async () => {
    for (const [tag, policy] of Object.entries(METHODS)) {
      if (policy.policy !== "deny") continue;
      const reply = await rpc.call(tag, fixtures[tag] ?? {});
      expect({ tag, failure: failureTag(reply) }).toEqual({ tag, failure: "EnvironmentAuthorizationError" });
    }
  }, 60_000);

  test("every thread method is refused for a thread that is not yours", async () => {
    for (const [tag, policy] of Object.entries(METHODS)) {
      if (policy.policy !== "thread") continue;
      const payload = { ...(fixtures[tag] as Record<string, unknown>), threadId: crypto.randomUUID() };
      const reply = await rpc.call(tag, payload);
      expect({ tag, failure: failureTag(reply) }).toEqual({ tag, failure: "EnvironmentAuthorizationError" });
    }
  }, 60_000);

  test("every path method is refused outside the thread workspaces", async () => {
    for (const [tag, policy] of Object.entries(METHODS)) {
      if (policy.policy !== "path" || policy.beforeThread) continue;
      for (const path of ["/etc", "/t3cloud/p/../../etc", "/t3cloud/t/x/workspace/../../../etc", "/"]) {
        const fixture = (fixtures[tag] ?? {}) as Record<string, unknown>;
        const fields = ["cwd", "worktreePath", "workspaceRoot", "path"].filter((field) => typeof fixture[field] === "string");
        const payload = { ...fixture, ...Object.fromEntries((fields.length ? fields : ["cwd"]).map((field) => [field, path])) };
        const reply = await rpc.call(tag, payload);
        expect({ tag, path, failure: failureTag(reply) }).toEqual({ tag, path, failure: "EnvironmentAuthorizationError" });
      }
    }
  }, 60_000);

  test("pull request, issue and clone methods answer or fail the way T3 declares", async () => {
    for (const [tag, policy] of Object.entries(METHODS)) {
      if (policy.policy !== "native" || policy.stream || !/^(pullRequests|issues|projectClone|sourceControl)\./.test(tag)) continue;
      const reply = await rpc.call(tag, fixtures[tag] ?? {});
      if (reply.exit?._tag === "Success") decodes(tag, reply.exit.value ?? null);
      else expect({ tag, failure: failureTag(reply) }).toMatchObject({ tag, failure: expect.stringMatching(/^(PullRequest|Issue|SourceControl)\w*Error$/) });
    }
  }, 60_000);

  test("static methods answer what T3 expects", async () => {
    for (const [tag, policy] of Object.entries(METHODS)) {
      if (policy.policy !== "static") continue;
      const want = policy.stream ? Math.max(1, (policy.items ?? []).length) : 1;
      if (policy.stream && (policy.items ?? []).length === 0) continue;
      const reply = await rpc.call(tag, fixtures[tag] ?? {}, want);
      if (policy.stream) for (const chunk of reply.chunks) decodes(tag, chunk);
      else {
        expect({ tag, exit: reply.exit?._tag }).toEqual({ tag, exit: "Success" });
        decodes(tag, reply.exit!.value);
      }
    }
  }, 60_000);

  test("config, lifecycle and the shell decode with T3's schemas", async () => {
    const config = await rpc.call("subscribeServerConfig", {});
    decodes("subscribeServerConfig", config.chunks[0]);
    const lifecycle = await rpc.call("subscribeServerLifecycle", {}, 2);
    for (const item of lifecycle.chunks) decodes("subscribeServerLifecycle", item);
    const shell = await rpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 2);
    for (const item of shell.chunks) decodes("orchestration.subscribeShell", item);
    expect((shell.chunks[1] as { kind: string }).kind).toBe("synchronized");
    const fallbackRoot = (config.chunks[0] as { config: { scratchWorkspaceRoot?: string } }).config.scratchWorkspaceRoot;
    const projects = (shell.chunks[0] as { snapshot: { projects: Array<{ title: string; workspaceRoot: string }> } }).snapshot.projects;
    expect(fallbackRoot).toBe(projects.find((project) => project.title === "default")!.workspaceRoot);
    for (const tag of ["server.getConfig", "server.probe", "server.getSettings", "server.refreshProviders", "orchestration.getArchivedShellSnapshot"]) {
      const reply = await rpc.call(tag, fixtures[tag] ?? {});
      expect({ tag, exit: reply.exit?._tag }).toEqual({ tag, exit: "Success" });
      decodes(tag, reply.exit!.value);
    }
  });

  test("T3 cannot change what belongs to the environment", async () => {
    for (const payload of [
      { patch: { providerInstances: {} } },
      { patch: { mcpServers: {}, autoUpdateProviders: true } },
      { patch: { enablePreviewTunnel: false } },
      { patch: {}, providerInstanceMutation: { operation: "remove", instanceId: "codex" } },
      { patch: { branchNamePrefix: "nope", secretProviders: {} } },
    ]) {
      const reply = await rpc.call("server.updateSettings", payload);
      expect({ payload, failure: failureTag(reply) }).toEqual({ payload, failure: "EnvironmentAuthorizationError" });
    }
    expect((await rpc.call("server.getSettings", {})).exit!.value).toMatchObject({ branchNamePrefix: "t3" });
  });

  test("T3 saves its own settings, and every window of the same person hears of it", async () => {
    const watcher = await openRpc(harness, token);
    const listening = watcher.call("subscribeServerConfig", {}, 2, 10_000);
    await Bun.sleep(300);
    const saved = await rpc.call("server.updateSettings", {
      patch: {
        branchNamePrefix: "gio",
        environmentName: "Cloud",
        automaticGitFetchInterval: 60_000,
        cloudSpeechCredentials: { openai: "sk-not-for-t3cloud" },
        projectSettingsOverrides: { elsewhere: { branchNamePrefix: "other", providerInstances: { codex: { enabled: true } } } },
      },
    });
    expect(saved.exit?._tag).toBe("Success");
    decodes("server.updateSettings", saved.exit!.value);
    const events = (await listening).chunks as Array<{ type: string }>;
    for (const event of events) decodes("subscribeServerConfig", event);
    expect(events[1]).toMatchObject({ type: "settingsUpdated", payload: { settings: { branchNamePrefix: "gio" } } });
    watcher.close();
    const read = (await rpc.call("server.getSettings", {})).exit!.value as Record<string, unknown>;
    expect(read).toMatchObject({
      branchNamePrefix: "gio",
      automaticGitFetchInterval: 60_000,
      promptSuggestionsEnabled: true,
      projectSettingsOverrides: { elsewhere: { branchNamePrefix: "other" } },
    });
    expect(JSON.stringify(read)).not.toContain("sk-not-for-t3cloud");
    expect((read.projectSettingsOverrides as Record<string, object>).elsewhere).not.toHaveProperty("providerInstances");
    const config = await rpc.call("server.getConfig", {});
    expect(config.exit!.value).toMatchObject({ environment: { label: "Cloud" }, settings: { branchNamePrefix: "gio" } });
    const rows = await harness.t3cloud.services.db.$client`select settings from t3_settings`;
    expect(rows).toHaveLength(1);
    expect(rows[0].settings).toStartWith("v2.");
    expect(rows[0].settings).not.toContain('"branchNamePrefix"');
    await rpc.call("server.updateSettings", { patch: { environmentName: "", branchNamePrefix: "t3" } });
    expect((await rpc.call("server.getSettings", {})).exit!.value).toMatchObject({ branchNamePrefix: "t3", environmentName: "" });
  });

  test("two settings saved at once are both kept", async () => {
    await Promise.all([
      rpc.call("server.updateSettings", { patch: { threadTitleInstructions: "Short titles" } }),
      rpc.call("server.updateSettings", { patch: { branchNameInstructions: "Name the ticket" } }),
      rpc.call("server.updateSettings", { patch: { removeAgentCreditsOnMerge: true } }),
    ]);
    expect((await rpc.call("server.getSettings", {})).exit!.value).toMatchObject({
      threadTitleInstructions: "Short titles", branchNameInstructions: "Name the ticket", removeAgentCreditsOnMerge: true,
    });
  });

  test("the project screen answers before a thread exists, without a sandbox", async () => {
    const shell = await rpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 1);
    const project = (shell.chunks[0] as { snapshot: { projects: Array<{ workspaceRoot: string }> } }).snapshot.projects[0]!;
    for (const tag of ["vcs.listRefs", "projects.searchEntries", "projects.listEntries", "projects.readFile", "review.getDiffPreview", "vcs.refreshStatus"]) {
      const payload = { ...(fixtures[tag] as Record<string, unknown>), cwd: project.workspaceRoot };
      const reply = await rpc.call(tag, payload);
      expect({ tag, exit: reply.exit?._tag }).toEqual({ tag, exit: "Success" });
      decodes(tag, reply.exit!.value);
    }
    const status = await rpc.call("subscribeVcsStatus", { cwd: project.workspaceRoot });
    decodes("subscribeVcsStatus", status.chunks[0]);
  });
});

describe("threads", () => {
  test("launch, forward, sleep, wake and delete", async () => {
    const environment = await readyEnvironment(alice, "app", { providers: ["codex"] });
    const shell = await rpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 1);
    const project = (shell.chunks[0] as { snapshot: { projects: Array<{ id: string; title: string }> } }).snapshot.projects.find(
      (candidate) => candidate.title === "app",
    )!;
    const threadId = crypto.randomUUID();
    const settings = (await rpc.call("server.getSettings", {})).exit!.value as {
      projectSettingsOverrides: Record<string, { providerInstances: Record<string, { enabled: boolean }> }>;
    };
    expect(settings.projectSettingsOverrides[project.id].providerInstances.codex.enabled).toBe(true);
    expect(settings.projectSettingsOverrides[project.id].providerInstances.claudeAgent.enabled).toBe(false);
    const catalog = await rpc.call("server.refreshProviders", { cwd: "/t3cloud/p/" + project.id });
    expect((catalog.exit!.value as { providers: { instanceId: string }[] }).providers.map((p) => p.instanceId)).toEqual(["codex"]);
    const otherProvider = { ...launchPayload(project.id, threadId), modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-4-5" } };
    const refusedProvider = await rpc.call("orchestration.launchThread", otherProvider, 1, 60_000);
    expect(failureTag(refusedProvider)).toBe("EnvironmentAuthorizationError");
    const launched = await rpc.call("orchestration.launchThread", launchPayload(project.id, threadId), 1, 60_000);
    expect(launched.exit?._tag).toBe("Success");
    decodes("orchestration.launchThread", launched.exit!.value);
    const worktree = (launched.exit!.value as { projection: { thread: { worktreePath: string } } }).projection.thread.worktreePath;
    expect(worktree).toContain(`/t/${threadId}/workspace/workspace`);

    const inSandbox = async () => {
      const client = await harness.t3cloud.fleet.clientFor(threadId);
      return Effect.runPromise(client["server.getSettings"]!({}) as Effect.Effect<Record<string, unknown>>);
    };
    expect(await inSandbox()).toMatchObject({ threadTitleInstructions: "Short titles", branchNamePrefix: "t3", providerInstances: { codex: { enabled: true } } });
    await rpc.call("server.updateSettings", { patch: {
      branchNamePrefix: "everywhere", projectSettingsOverrides: { [project.id]: { branchNamePrefix: "here" } },
      textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
    } });
    for (let attempt = 0; attempt < 50 && (await inSandbox()).branchNamePrefix !== "here"; attempt++) await Bun.sleep(100);
    expect(await inSandbox()).toMatchObject({ branchNamePrefix: "here", textGenerationModelSelection: { instanceId: "codex" } });

    const refresh = await rpc.call("server.refreshProviders", { cwd: worktree }, 1, 60_000);
    expect(refresh.exit?._tag).toBe("Success");
    decodes("server.refreshProviders", refresh.exit!.value);
    const providers = (refresh.exit!.value as { providers: { instanceId: string }[] }).providers;
    expect(providers.map((provider) => provider.instanceId)).toEqual(["codex"]);
    const disabled = await rpc.call("server.refreshProviders", { cwd: worktree, instanceId: "claudeAgent" });
    expect(failureTag(disabled)).toBe("EnvironmentAuthorizationError");

    const taken = await rpc.call("orchestration.launchThread", launchPayload(project.id, threadId), 1, 60_000);
    expect(failureTag(taken)).toBe("EnvironmentAuthorizationError");

    const switched = await rpc.call("orchestration.dispatchCommand", {
      type: "thread.model-selection.set",
      commandId: crypto.randomUUID(),
      threadId,
      modelSelection: { instanceId: "opencode", model: "x" },
    });
    expect(failureTag(switched)).toBe("EnvironmentAuthorizationError");

    const opened = await rpc.call("terminal.open", { cwd: worktree, terminalId: "order", threadId }, 1, 30_000);
    expect(opened.exit?._tag).toBe("Success");
    await Bun.sleep(1500);
    const typed = "echo the-quick-brown-fox-jumps-over-the-lazy-dog-0123456789 > typed.txt\n";
    const writes = [...typed].map((data) => rpc.call("terminal.write", { data, terminalId: "order", threadId }, 1, 30_000));
    expect((await Promise.all(writes)).every((reply) => reply.exit?._tag === "Success")).toBe(true);
    let typedBack = "";
    for (let attempt = 0; attempt < 50 && !typedBack; attempt++) {
      const read = await rpc.call("projects.readFile", { cwd: worktree, relativePath: "typed.txt" });
      if (read.exit?._tag === "Success") typedBack = (read.exit.value as { contents: string }).contents;
      else await Bun.sleep(100);
    }
    expect(typedBack.trim()).toBe("the-quick-brown-fox-jumps-over-the-lazy-dog-0123456789");

    const entries = await rpc.call("projects.listEntries", { cwd: worktree });
    expect(entries.exit?._tag).toBe("Success");

    const detail = await fetch(`${harness.url}/api/orchestration/threads/${threadId}`, {
      headers: { authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2" },
    });
    expect(detail.status).toBe(200);

    const after = await rpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 1);
    decodes("orchestration.subscribeShell", after.chunks[0]);
    const shellThreads = (after.chunks[0] as { snapshot: { threads: Array<{ id: string; title: string }> } }).snapshot.threads;
    expect(shellThreads.map((thread) => thread.id)).toContain(threadId);

    const listed = await alice.client.call(Ops.threadsList, { environmentId: environment.id });
    expect(listed.map((thread) => thread.id)).toEqual([threadId]);
    expect(listed[0]!.sandbox?.state).toBe("awake");

    const open = { threadId, requestCompletionMarker: true };
    await rpc.call("orchestration.subscribeThread", open, 2, 30_000);
    const followed = rpc.call("orchestration.subscribeThread", open, 4, 60_000);
    const awakeStatus = await rpc.call("subscribeVcsStatus", { cwd: worktree }, 1, 30_000);
    expect((awakeStatus.chunks[0] as { local: { isRepo: boolean } }).local.isRepo).toBe(true);

    const slept = await alice.client.call(Ops.threadsSleep, { id: threadId });
    expect(slept.sandbox?.state).toBe("asleep");
    const passive = await rpc.call("vcs.refreshBranch", { cwd: worktree });
    expect(passive.exit?._tag).toBe("Success");
    expect((await alice.client.call(Ops.threadsGet, { id: threadId })).sandbox?.state).toBe("asleep");
    const asleepStatus = await rpc.call("subscribeVcsStatus", { cwd: worktree }, 1, 30_000);
    expect(asleepStatus.chunks[0]).toEqual(awakeStatus.chunks[0]);
    expect((await alice.client.call(Ops.threadsGet, { id: threadId })).sandbox?.state).toBe("asleep");

    const woke = await rpc.call("projects.listEntries", { cwd: worktree }, 1, 60_000);
    expect(woke.exit?._tag).toBe("Success");
    const { chunks, exit } = await followed;
    expect(exit).toBeNull();
    expect((chunks as { kind: string }[]).map(({ kind }) => kind)).toEqual(["snapshot", "synchronized", "snapshot", "synchronized"]);
    expect((await alice.client.call(Ops.threadsGet, { id: threadId })).sandbox?.state).toBe("awake");

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="red"/></svg>';
    expect((await rpc.call("projects.writeFile", { cwd: worktree, relativePath: "shot.svg", contents: svg })).exit?._tag).toBe("Success");
    const minted = await rpc.call("assets.createUrl", { resource: { _tag: "workspace-file", threadId, path: "shot.svg" } });
    expect(minted.exit?._tag).toBe("Success");
    const relativeUrl = (minted.exit!.value as { relativeUrl: string }).relativeUrl;
    expect(relativeUrl).toMatch(/^\/api\/assets\/b1\./);
    const image = await fetch(`${harness.url}${relativeUrl}`);
    expect(image.status).toBe(200);
    expect(await image.text()).toContain("<svg");
    const forged = relativeUrl.replace(/\.([A-Za-z0-9_-]+)\//, ".AAAA$1/");
    expect((await fetch(`${harness.url}${forged}`)).status).toBe(404);
    const stranger = await rpc.call("assets.createUrl", { resource: { _tag: "workspace-file", threadId: crypto.randomUUID(), path: "shot.svg" } });
    expect(failureTag(stranger)).toBe("EnvironmentAuthorizationError");
    const draft = await rpc.call("assets.createUrl", { resource: { _tag: "draft-workspace-file", cwd: "/etc", path: "passwd" } });
    expect(failureTag(draft)).toBe("EnvironmentAuthorizationError");

    for (let slashes = 1; slashes <= 40; slashes++) await rpc.call("vcs.refreshBranch", { cwd: worktree + "/".repeat(slashes) });
    expect(harness.t3cloud.gateway.rememberedCount()).toBeLessThanOrEqual(32);

    await alice.client.call(Ops.threadsSleep, { id: threadId });
    const waiting = [0, 1, 2, 3, 4].map(() => rpc.call("subscribeVcsBranch", { cwd: worktree }, 5, 300).catch(() => null));
    await Promise.all(waiting);
    await Bun.sleep(100);
    expect(harness.t3cloud.fleet.waitingOn(threadId)).toBe(0);

    await alice.client.call(Ops.threadsDelete, { id: threadId });
    expect(harness.t3cloud.gateway.rememberedCount()).toBe(0);
    expect(await alice.client.call(Ops.threadsList, {})).toEqual([]);
    const gone = await rpc.call("projects.listEntries", { cwd: worktree });
    expect(failureTag(gone)).toBe("EnvironmentAuthorizationError");
  }, 120_000);

  test("launching in a project that is not yours is refused", async () => {
    const reply = await rpc.call("orchestration.launchThread", launchPayload(crypto.randomUUID()), 1, 30_000);
    expect(failureTag(reply)).toBe("EnvironmentAuthorizationError");
  });
});

describe("schedules", () => {
  const save = (fields: Record<string, unknown>) => rpc.call("scheduledTasks.upsert", {
    ...(fixtures["scheduledTasks.upsert"] as Record<string, unknown>), modelSelection: { instanceId: "codex", model: "gpt-5" }, title: "nightly", prompt: "check the build", ...fields,
  });

  test("a window saves, turns off, runs and deletes a schedule, and the others see it", async () => {
    const environment = await readyEnvironment(alice, "scheduled", { providers: ["codex"] });
    const watching = rpc.call("scheduledTasks.subscribe", {}, 2);
    const saved = await save({ projectId: environment.id, enabled: true, threadMode: "continue" });
    decodes("scheduledTasks.upsert", saved.exit!.value);
    const { id } = (saved.exit!.value as { task: { id: string } }).task;
    const [empty, listed] = (await watching).chunks as { tasks: unknown[]; timeZone: string }[];
    decodes("scheduledTasks.subscribe", listed);
    expect(empty!.tasks).toEqual([]);
    expect(listed).toMatchObject({ tasks: [{ id, title: "nightly", enabled: true }], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    const off = await rpc.call("scheduledTasks.setEnabled", { id, enabled: false });
    expect(off.exit!.value).toMatchObject({ task: { enabled: false, nextRunAt: null } });

    const ran = await rpc.call("scheduledTasks.runNow", { id }, 1, 60_000);
    decodes("scheduledTasks.runNow", ran.exit!.value);
    const { threadId, runCount } = (ran.exit!.value as { task: { threadId: string; runCount: number } }).task;
    expect({ threadId: typeof threadId, runCount }).toEqual({ threadId: "string", runCount: 1 });
    const client = await harness.t3cloud.fleet.clientFor(threadId);
    const sent = await Effect.runPromise(client["orchestration.getThreadProjection"]!({ threadId, fields: ["messages"] }) as Effect.Effect<{ messages: unknown[] }>);
    expect(sent.messages).toMatchObject([{ text: "check the build", scheduledTaskId: id, role: "user" }]);
    const shell = await rpc.call("orchestration.subscribeShell", fixtures["orchestration.subscribeShell"], 1);
    expect((shell.chunks[0] as { snapshot: { threads: unknown[] } }).snapshot.threads).toContainEqual(expect.objectContaining({ id: threadId, title: "nightly" }));

    const listedTask = async () => ((await rpc.call("scheduledTasks.subscribe", {})).chunks[0] as { tasks: { lastRunInProgress?: boolean }[] }).tasks[0]!;
    await until(listedTask, (task) => !task.lastRunInProgress, 60_000);
    const again = await rpc.call("scheduledTasks.runNow", { id }, 1, 60_000);
    expect(again.exit!.value).toMatchObject({ task: { threadId, runCount: 2 } });
    expect((await rpc.call("scheduledTasks.delete", { id })).exit!.value).toEqual({ id });
    expect(((await rpc.call("scheduledTasks.subscribe", {})).chunks[0] as { tasks: unknown[] }).tasks).toEqual([]);
  }, 120_000);

  test("webhooks, commands before a run and providers the environment lacks are refused with a reason", async () => {
    const { projectId } = (await rpc.call("projects.ensureScratch", {})).exit!.value as { projectId: string };
    for (const [fields, message] of [
      [{ schedule: { type: "webhook" } }, "webhook"],
      [{ gateScript: "true" }, "command before"],
      [{ modelSelection: { instanceId: "nobody", model: "x" } }, "does not offer"],
    ] as const) {
      const reply = await save({ projectId, ...fields });
      expect(failureTag(reply)).toBe("ScheduledTaskError");
      expect(reply.exit!.cause![0]!.error!.message).toContain(message);
    }
  });
});

describe("phone notifications", () => {
  test("a run that ends in a real sandbox reaches the phone of the person who asked for it", async () => {
    const { notifications } = harness.t3cloud;
    notifications.timing.cooldown = 0;
    const environment = await readyEnvironment(alice, "notified", { providers: ["codex"] });
    const asked = await alice.client.call(Ops.notificationsTurnOn, { email: "alice@t3.example" });
    expect(asked).toMatchObject({ status: "asking", code: relay.codeOf(relay.latest()) });
    relay.approve(relay.latest(), "alice-t3");
    await notifications.checkRequests();
    expect(await alice.client.call(Ops.notificationsGet, {})).toMatchObject({ status: "on", sentTo: "a***@t3.example", code: null });

    const threadId = crypto.randomUUID();
    const launched = await rpc.call("orchestration.launchThread", {
      ...launchPayload(environment.id, threadId), title: "Fix the login", initialMessage: { text: "words only for the agent", attachments: [] },
    }, 1, 60_000);
    expect(launched.exit?._tag).toBe("Success");
    const notices = () => relay.delivered.filter((notice) => notice.threadId === threadId);
    await until(async () => notices().length, (count) => count > 0, 60_000);
    expect(notices()).toMatchObject([{ account: "alice-t3", threadId, state: { phase: "failed", threadTitle: "Fix the login", projectTitle: "notified", modelTitle: "gpt-5" } }]);
    expect(JSON.stringify(relay.delivered)).not.toContain("words only");
    expect(await alice.client.call(Ops.notificationsTest, {}).catch((error: Error) => error.message)).toEqual({ phones: 1 });
    await alice.client.call(Ops.notificationsTurnOff, {});
    expect(await alice.client.call(Ops.notificationsGet, {})).toMatchObject({ status: "off", sentTo: null });
  }, 120_000);
});

describe("attachments", () => {
  const picture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const notes = Buffer.from("notes from my phone\n");
  const assetOf = async (attachmentId: string) => rpc.call("assets.createUrl", { resource: { _tag: "attachment", attachmentId } }, 1, 30_000);
  const bytesOf = async (attachmentId: string) => {
    const minted = await assetOf(attachmentId);
    decodes("assets.createUrl", minted.exit!.value);
    const response = await fetch(`${harness.url}${(minted.exit!.value as { relativeUrl: string }).relativeUrl}`);
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), headers: response.headers };
  };
  type Message = { id: string; attachments: { id: string; name: string; type: string }[] };
  const messagesOf = async (threadId: string) => {
    const client = await harness.t3cloud.fleet.clientFor(threadId);
    return (await Effect.runPromise(client["orchestration.getThreadProjection"]!({ threadId }) as Effect.Effect<{ messages: Message[] }>)).messages;
  };

  test("a thread without a project starts in the default environment", async () => {
    const answer = await rpc.call("projects.ensureScratch", {});
    decodes("projects.ensureScratch", answer.exit!.value);
    const { scratchWorkspaceRoot } = (await rpc.call("server.getConfig", {})).exit!.value as { scratchWorkspaceRoot: string };
    expect(scratchWorkspaceRoot).toBe(`/t3cloud/p/${(answer.exit!.value as { projectId: string }).projectId}`);
  });

  test("a file waits on the server until it is sent, and can be seen or removed there", async () => {
    const minted = await rpc.call("attachments.createUploadUrl", { name: "a.png", mimeType: "image/png", sizeBytes: picture.byteLength });
    decodes("attachments.createUploadUrl", minted.exit!.value);
    const { attachment, response, url } = await attach(harness, rpc, picture, { name: "captura de pantalla.png", mimeType: "image/png" });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect((await fetch(`${harness.url}${url}`, { method: "POST", body: picture })).status).toBe(404);
    const seen = await bytesOf(attachment.id);
    expect(seen.bytes.equals(picture)).toBe(true);
    expect(seen.headers.get("content-type")).toBe("image/png");
    const page = await attach(harness, rpc, Buffer.from("<script>1</script>"), { type: "file", name: "x.html", mimeType: "text/html" });
    expect(page.attachment.id).toEndWith("-html");
    const served = await bytesOf(page.attachment.id);
    expect(served.headers.get("content-type")).toBe("application/octet-stream");
    expect(served.headers.get("content-security-policy")).toContain("sandbox");
    const removed = await rpc.call("attachments.delete", { attachmentId: attachment.id });
    expect(removed.exit?._tag).toBe("Success");
    expect(failureTag(await assetOf(attachment.id))).toBe("AssetAttachmentNotFoundError");
  });

  test("a file larger or smaller than announced, or over the limit, is refused", async () => {
    const minted = async (sizeBytes: number) => rpc.call("attachments.createUploadUrl", { type: "file", name: "a.txt", mimeType: "text/plain", sizeBytes });
    expect(failureTag(await minted(51 * 1024 * 1024))).toBe("EnvironmentAuthorizationError");
    const { relativeUrl } = (await minted(3)).exit!.value as { relativeUrl: string };
    expect((await fetch(`${harness.url}${relativeUrl}`, { method: "POST", body: "four" })).status).toBe(400);
  });

  test("files reach the sandbox with the first message and with the next ones", async () => {
    const { projectId } = (await rpc.call("projects.ensureScratch", {})).exit!.value as { projectId: string };
    await alice.client.call(Ops.buildsStart, { environmentId: "default" });
    await whenReady(alice, "default");
    const image = (await attach(harness, rpc, picture, { name: "shot.png", mimeType: "image/png" })).attachment;
    const file = (await attach(harness, rpc, notes, { type: "file", name: "notes.txt", mimeType: "text/plain" })).attachment;
    const threadId = crypto.randomUUID();
    const launched = await rpc.call("orchestration.launchThread", {
      ...launchPayload(projectId, threadId), initialMessage: { text: "look at this", attachments: [image, file] },
    }, 1, 60_000);
    expect(launched.exit?._tag).toBe("Success");
    const [first] = await messagesOf(threadId);
    expect(first!.attachments.map(({ name }) => name)).toEqual(["shot.png", "notes.txt"]);
    for (const { id } of first!.attachments) expect(id).toStartWith(`${threadId}-`);
    expect((await bytesOf(first!.attachments[0]!.id)).bytes.equals(picture)).toBe(true);
    expect((await bytesOf(first!.attachments[1]!.id)).bytes.equals(notes)).toBe(true);

    const second = (await attach(harness, rpc, notes, { type: "file", name: "second.txt", mimeType: "text/plain" })).attachment;
    const messageId = crypto.randomUUID();
    const command = {
      type: "message.dispatch", commandId: crypto.randomUUID(), threadId, messageId, text: "and this", attachments: [second],
      createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" },
    };
    for (let attempt = 0; attempt < 2; attempt++) expect((await rpc.call("orchestration.dispatchCommand", command, 1, 60_000)).exit?._tag).toBe("Success");
    const sent = (await messagesOf(threadId)).filter(({ id }) => id === messageId);
    expect(sent.map(({ attachments }) => attachments.map(({ name }) => name))).toEqual([["second.txt"]]);
    expect((await bytesOf(sent[0]!.attachments[0]!.id)).bytes.equals(notes)).toBe(true);
  }, 180_000);

  test("a new thread is refused before it gets a sandbox when a file is gone", async () => {
    const { projectId } = (await rpc.call("projects.ensureScratch", {})).exit!.value as { projectId: string };
    const { attachment } = await attach(harness, rpc, picture, { name: "gone.png", mimeType: "image/png" });
    await rpc.call("attachments.delete", { attachmentId: attachment.id });
    const threadId = crypto.randomUUID();
    const refused = await rpc.call("orchestration.launchThread", { ...launchPayload(projectId, threadId), initialMessage: { text: "x", attachments: [attachment] } });
    expect(refused.exit?.cause?.[0]?.error?.message).toContain("attach it again");
    expect((await alice.client.call(Ops.threadsList, {})).map(({ id }) => id)).not.toContain(threadId);
  });
});

describe("linking another machine", () => {
  const pairingCode = async () => (await alice.client.call(Ops.connectionsCreate, {})).code;
  const errorOf = async (response: Response) => ({ status: response.status, error: ((await response.json()) as { error?: string }).error });

  test("only T3 Code registers, and only to come back to its own machine", async () => {
    expect((await register(harness)).status).toBe(201);
    expect(await errorOf(await register(harness, { software_id: "another-agent" }))).toEqual({ status: 400, error: "invalid_client_metadata" });
    for (const uri of ["https://evil.example/cb", "http://evil.example/cb", "http://127.0.0.1@evil.example/", "javascript:alert(1)", "http://127.0.0.1/#x"])
      expect(await errorOf(await register(harness, { redirect_uris: [uri] }))).toEqual({ status: 400, error: "invalid_redirect_uri" });
  });

  test("a link needs a fresh pairing code, PKCE and the address it registered", async () => {
    expect((await approve(harness, "wrong", "full-access")).body.message).toContain("wrong, already used or expired");
    const code = await pairingCode();
    expect((await approve(harness, code, "everything")).status).toBe(400);
    expect((await approve(harness, code, "full-access", { redirect_uri: "http://127.0.0.1/other" })).status).toBe(400);
    expect((await approve(harness, code, "full-access", { client_id: "forged.signature" })).status).toBe(400);
    expect((await approve(harness, code, "full-access", { code_challenge_method: "plain" })).answer!.get("error")).toBe("invalid_request");
    expect((await approve(harness, code, "full-access", { resource: "https://elsewhere.example/mcp" })).answer!.get("error")).toBe("invalid_target");
    expect((await approve(harness, code, "full-access")).answer!.get("code")).toBeTruthy();
    expect((await approve(harness, code, "full-access")).status).toBe(400);
  });

  test("a code gives one token, and a wrong verifier spends it", async () => {
    const good = await approve(harness, await pairingCode(), "auto");
    expect(good.answer!.get("iss")).toBe(harness.url);
    expect((await good.token()).status).toBe(200);
    expect(await errorOf(await good.token())).toEqual({ status: 400, error: "invalid_grant" });
    const guessed = await approve(harness, await pairingCode(), "auto");
    expect(await errorOf(await guessed.token({ code_verifier: "a".repeat(43) }))).toEqual({ status: 400, error: "invalid_grant" });
    expect(await errorOf(await guessed.token())).toEqual({ status: 400, error: "invalid_grant" });
  });

  test("/mcp speaks to links alone", async () => {
    const linked = await link(harness, alice);
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const listed = await linked.post(list);
    expect(new Date(listed.headers.get("t3-link-expires-at")!).getTime()).toBeGreaterThan(Date.now());
    const { result } = (await listed.json()) as { result: { tools: { name: string }[] } };
    expect(result.tools.map(({ name }) => name)).toContain("t3_thread_import");
    expect((await linked.post(list, { origin: harness.url })).status).toBe(403);
    expect((await linked.post(list, { "t3-mode-limit": "everything" })).status).toBe(400);
    expect((await linked.post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await linked.post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).headers.get("mcp-session-id")).toBeTruthy();
    expect((await fetch(`${harness.url}/mcp`, { headers: { authorization: `Bearer ${linked.token}` } })).status).toBe(405);
    for (const headers of [{}, { authorization: `Bearer ${token}` }, { authorization: `Bearer ${alice.bearer}` }] as Record<string, string>[]) {
      const refused = await postJson(`${harness.url}/mcp`, list, headers);
      expect(await errorOf(refused)).toEqual({ status: 401, error: "invalid_mcp_credential" });
    }
    expect((await ticket(harness, linked.token)).status).toBe(401);
    expect((await fetch(`${harness.url}/t3cloud/v1/connections`, { headers: { authorization: `Bearer ${linked.token}` } })).status).toBe(401);
  });

  test("tools t3cloud does not carry are refused", async () => {
    const linked = await link(harness, alice);
    for (const name of ["t3_project_delete", "t3_thread_transfer", "t3_mcp_server_update", "schedule_task", "constructor", "nothing"])
      expect({ name, code: await linked.refusal(name) }).toEqual({ name, code: "capability_denied" });
    expect(await linked.refusal("t3_project_list", { environmentId: "elsewhere" })).toBe("capability_denied");
    expect(await linked.refusal("t3_thread_launch", { projectId: "nope", title: "x" })).toBe("invalid_request");
    expect(await linked.refusal("t3_thread_launch", { scratch: true, title: "x", workspaceStrategy: { type: "existing_worktree", worktreePath: "/etc" } })).toBe("invalid_request");
  });

  test("a call beyond what a link may do is refused whatever the caller claims", async () => {
    const linked = await link(harness, alice, "approval-required");
    const launch = { scratch: true, title: "x" };
    expect(await linked.refusal("t3_thread_launch", { ...launch, runtimeMode: "full-access" })).toBe("runtime_mode_escalation_denied");
    expect(await linked.refusal("t3_thread_launch", { ...launch, runtimeMode: "full-access" }, { "t3-mode-limit": "full-access/default" })).toBe("runtime_mode_escalation_denied");
    expect(await linked.refusal("t3_thread_launch", { ...launch, interactionMode: "default" }, { "t3-mode-limit": "approval-required/plan" })).toBe("interaction_mode_escalation_denied");
  });
});
