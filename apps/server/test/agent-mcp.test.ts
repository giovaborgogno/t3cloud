import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Ops from "@t3cloud/contract";
import { threadToken } from "../src/mcp/thread-token.ts";
import { cloneLocally } from "./fixtures/github.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import type { RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

type Headers = Record<string, string>;
type ToolResult = { content: { text: string }[]; structuredContent: any; isError?: boolean };

let harness: Harness;
let alice: Member;
let rpc: RawRpc;
let environmentId: string;
let threadId: string;
let inThread: Headers;

const post = (headers: Headers, body: unknown, path = "/t3cloud/mcp", signal?: AbortSignal) =>
  fetch(`${harness.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal });
const ask = async (headers: Headers, method: string, params: unknown = {}) =>
  (await post(headers, { jsonrpc: "2.0", id: 1, method, params })).json() as Promise<{ result: any; error?: { code: number } }>;
const callTool = async (headers: Headers, name: string, input: unknown = {}) =>
  (await ask(headers, "tools/call", { name, arguments: input })).result as ToolResult;
const answered = async (headers: Headers, name: string, input: unknown = {}) => {
  const { isError, content, structuredContent } = await callTool(headers, name, input);
  if (isError) throw new Error(content[0]!.text);
  return structuredContent;
};
const refusal = async (headers: Headers, name: string, input: unknown = {}) => {
  const { isError, content } = await callTool(headers, name, input);
  expect(isError).toBe(true);
  return content[0]!.text;
};
const environment = (id = environmentId) => alice.client.call(Ops.environmentsGet, { id });
const built = (id = environmentId) => until(() => environment(id), ({ build }) => build?.status === "ready" || build?.status === "failed", 60_000);
const launch = async (projectId: string) => {
  const id = crypto.randomUUID();
  const { exit } = await rpc.call("orchestration.launchThread", launchPayload(projectId, id), 1, 60_000);
  expect(exit?._tag).toBe("Success");
  return id;
};

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open" });
  cloneLocally(harness);
  alice = await harness.signUp("alice@example.com");
  const created = await readyEnvironment(alice, "app", {
    setupScript: "echo base",
    variables: [{ name: "PLAIN", value: "one", secret: false }, { name: "HIDDEN", value: "kept-secret", secret: true }],
  });
  environmentId = created.id;
  rpc = await openRpc(harness, (await pair(harness, alice)).token);
  threadId = await launch(environmentId);
  inThread = { authorization: `Bearer ${threadToken(harness.t3cloud.services, threadId)}` };
}, 120_000);

afterAll(async () => {
  rpc?.close();
  await harness?.close();
}, 60_000);

describe("a person's agent", () => {
  test("uses every tool with an API key", async () => {
    const { key } = await alice.client.call(Ops.apiKeysCreate, { name: "laptop" });
    const headers = { authorization: `Bearer ${key}` };
    const { result } = await ask(headers, "initialize", { protocolVersion: "2025-03-26" });
    expect(result).toMatchObject({ protocolVersion: "2025-03-26", serverInfo: { name: "t3cloud" } });
    const { tools } = (await ask(headers, "tools/list")).result as { tools: { name: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean } }[] };
    const names = tools.map(({ name }) => name);
    expect(names).toContain("environments_update");
    expect(names).not.toContain("apiKeys_create");
    for (const { inputSchema } of tools) expect(inputSchema.type).toBe("object");
    expect(tools.find(({ name }) => name === "environments_list")!.annotations.readOnlyHint).toBe(true);
    expect((await answered({ "x-api-key": key }, "environments_list")).items.map(({ name }: { name: string }) => name)).toContain("app");
    expect(await refusal(headers, "environments_get", { id: "nope" })).toContain("not_found");
    expect(await refusal(headers, "environments_get", { id: "app", extra: 1 })).toContain("invalid_input");
    expect((await ask(headers, "tools/call", { name: "nope" })).error!.code).toBe(-32602);
    expect((await ask(headers, "nope")).error!.code).toBe(-32601);
  });

  test("is told where to sign in, and a browser's cookie is not enough", async () => {
    for (const headers of [{}, { cookie: alice.cookie }, { authorization: "Bearer t3cloud_wrong" }, { authorization: "Bearer t3cloud_thread_wrong.wrong" }] as Headers[]) {
      const response = await post(headers, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/t3cloud/mcp");
    }
    expect((await post({ ...inThread, origin: "https://evil.example" }, {})).status).toBe(403);
    expect((await fetch(`${harness.url}/t3cloud/mcp`, { headers: inThread })).status).toBe(405);
  });

  test("signs in through the browser and gets a key the person can delete", async () => {
    const resource = `${harness.url}/t3cloud/mcp`;
    const found = await fetch(`${harness.url}/.well-known/oauth-protected-resource/t3cloud/mcp`).then((response) => response.json());
    expect(found).toMatchObject({ resource, authorization_servers: [`${harness.url}/t3cloud`] });
    const server = await fetch(`${harness.url}/.well-known/oauth-authorization-server/t3cloud`).then((response) => response.json());
    expect(server).toMatchObject({ issuer: `${harness.url}/t3cloud`, code_challenge_methods_supported: ["S256"] });
    const register = (redirect: string) => fetch(server.registration_endpoint, { method: "POST", body: JSON.stringify({ client_name: "Claude Code", redirect_uris: [redirect] }) });
    for (const redirect of ["javascript:alert(1)", "http://evil.example/callback", "data:text/html,x", "https://user:pass@evil.example/"])
      expect((await register(redirect)).status).toBe(400);
    const redirect_uri = "http://localhost:4567/callback";
    const { client_id } = await (await register(redirect_uri)).json();
    const describeClient = (redirect: string) => fetch(`${harness.url}/t3cloud/oauth/client?${new URLSearchParams({ client_id, redirect_uri: redirect })}`);
    expect(await (await describeClient(redirect_uri)).json()).toEqual({ name: "Claude Code", destination: "an app on this computer" });
    expect((await describeClient("http://localhost:9999/other")).status).toBe(400);

    const verifier = "v".repeat(64);
    const request = {
      client_id, redirect_uri, state: "s1", response_type: "code", resource, approve: true,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    };
    const decide = (headers: Headers, body: object = request) => post(headers, body, "/t3cloud/oauth/decision");
    const { key } = await alice.client.call(Ops.apiKeysCreate, { name: "other" });
    const signedIn = { cookie: alice.cookie, origin: harness.url };
    expect((await decide({})).status).toBe(401);
    expect((await decide({ authorization: `Bearer ${key}` })).status).toBe(401);
    expect((await decide({ ...signedIn, "x-api-key": key })).status).toBe(401);
    expect((await decide({ cookie: alice.cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await decide(signedIn, { ...request, client_id: `${client_id}x` })).status).toBe(400);
    const answer = async (body: object = request) => new URL((await (await decide(signedIn, body)).json()).redirectTo).searchParams;
    expect((await answer({ ...request, approve: false })).get("error")).toBe("access_denied");
    expect((await answer({ ...request, code_challenge_method: "plain" })).get("error")).toBe("invalid_request");
    expect((await answer({ ...request, resource: "https://evil.example/mcp" })).get("error")).toBe("invalid_target");

    const exchange = (code: string, code_verifier = verifier) => fetch(server.token_endpoint, {
      method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, client_id, redirect_uri, code_verifier, resource }),
    });
    expect((await exchange((await answer()).get("code")!, "w".repeat(64))).status).toBe(400);
    const approved = await answer();
    expect(approved.get("state")).toBe("s1");
    expect(approved.get("iss")).toBe(`${harness.url}/t3cloud`);
    const { access_token } = await (await exchange(approved.get("code")!)).json();
    expect((await exchange(approved.get("code")!)).status).toBe(400);
    const headers = { authorization: `Bearer ${access_token}` };
    expect((await answered(headers, "account_get")).user.email).toBe("alice@example.com");
    const saved = (await alice.client.call(Ops.apiKeysList, {})).find(({ name }) => name === "Claude Code")!;
    await alice.client.call(Ops.apiKeysDelete, { id: saved.id });
    expect((await post(headers, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });
});

type Card = { message: string; leave: () => void; answer: (action: string) => Promise<Response>; result: Promise<ToolResult> };

async function openCard(name: string, input: unknown): Promise<Card> {
  const started = await post(inThread, { jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: { elicitation: {} } } });
  const session = { ...inThread, "mcp-session-id": started.headers.get("mcp-session-id")! };
  const stop = new AbortController();
  const response = await post(session, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: input } }, undefined, stop.signal);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const events = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const next = async (): Promise<any> => {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end >= 0) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, end))?.[1];
        buffer = buffer.slice(end + 2);
        if (data) return JSON.parse(data);
        continue;
      }
      const { done, value } = await events.read();
      if (done) throw new Error("the stream ended");
      buffer += value;
    }
  };
  const { id, method, params } = await next();
  expect(method).toBe("elicitation/create");
  expect(params.requestedSchema).toEqual({ type: "object", properties: {} });
  const result = next().then(({ id: answered, result }) => (expect(answered).toBe(7), result));
  result.catch(() => undefined);
  return {
    message: params.message,
    answer: (action) => post(session, { jsonrpc: "2.0", id, result: { action } }),
    leave: () => stop.abort(),
    result,
  };
}

let projection: { messages: object[]; turnItems: object[] } = { messages: [], turnItems: [] };

const respond = (command: object, from = rpc) =>
  from.call("orchestration.dispatchCommand", { commandId: crypto.randomUUID(), threadId, ...command });
const click = (message: string, decision: string, from = rpc) => {
  projection = { messages: [], turnItems: [{ type: "approval_request", requestId: "r1", prompt: message }] };
  return respond({ type: "runtime-request.respond", requestId: "r1", decision }, from);
};
const write = (shown: string, text: string, extra: object = {}) => {
  projection = { messages: [{ role: "user", text: "hi" }, { role: "assistant", text: shown }], turnItems: [] };
  return respond({ type: "message.dispatch", messageId: crypto.randomUUID(), text, attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" }, ...extra });
};

describe("an agent in a thread", () => {
  beforeAll(() => {
    const { fleet } = harness.t3cloud;
    const clientFor = fleet.clientFor.bind(fleet);
    fleet.clientFor = async (id) => {
      const client = await clientFor(id);
      return new Proxy(client, {
        get: (target, method: string) => {
          if (method === "orchestration.getThreadProjection" && id === threadId) return () => Effect.succeed(projection);
          return method === "orchestration.dispatchCommand" && id === threadId ? () => Effect.succeed({ sequence: 1 }) : target[method];
        },
      });
    };
  });

  test("finds the same tools as on the person's machine, with a key that opens nothing else", async () => {
    const client = await harness.t3cloud.fleet.clientFor(threadId);
    const { mcpServers } = await Effect.runPromise(client["server.getSettings"]!({}) as Effect.Effect<{ mcpServers: Record<string, any> }>);
    expect(mcpServers.t3cloud).toMatchObject({ enabled: true, transport: { type: "http", url: `${harness.url}/t3cloud/mcp` } });
    const listed = await rpc.call("server.getSettings", {});
    expect((listed.exit!.value as { mcpServers: object }).mcpServers).toEqual({});
    const { key } = await alice.client.call(Ops.apiKeysCreate, { name: "same" });
    expect((await ask(inThread, "tools/list")).result).toEqual((await ask({ "x-api-key": key }, "tools/list")).result);
    expect((await ask(inThread, "initialize")).result.instructions).toContain(environmentId);
    expect((await fetch(`${harness.url}/t3cloud/v1/account`, { headers: inThread })).status).toBe(401);
  });

  test("reads without asking, and never sees the value of a secret", async () => {
    const seen = await answered(inThread, "environments_get", { id: environmentId });
    expect(seen).toMatchObject({ name: "app", setupScript: "echo base" });
    expect(seen.variables).toEqual([{ name: "HIDDEN", value: null, secret: true }, { name: "PLAIN", value: "one", secret: false }]);
  });

  test("shows the person what changes and does it when they approve", async () => {
    const card = await openCard("environments_update", {
      id: environmentId, setupScript: "echo base\necho more", variables: [{ name: "HIDDEN", secret: true }, { name: "PLAIN", value: "two", secret: false }],
    });
    expect(card.message).toBe("Change the environment app?\n\nSetup script:\n+ echo more\n\nVariables:\n~ PLAIN=two");
    expect((await environment()).setupScript).toBe("echo base");
    await click(card.message, "accept");
    expect((await card.answer("accept")).status).toBe(202);
    expect((await card.result).structuredContent).toMatchObject({ setupScript: "echo base\necho more" });
    expect((await built()).variables).toEqual([{ name: "HIDDEN", value: null, secret: true }, { name: "PLAIN", value: "two", secret: false }]);
  }, 90_000);

  test("creates an environment", async () => {
    const card = await openCard("environments_create", { name: "from-a-thread", repositories: [{ url: "acme/api" }], variables: [{ name: "KEY", value: "do-not-show", secret: true }] });
    expect(card.message).toContain("Create the environment from-a-thread?");
    expect(card.message).toContain("+ KEY (secret)");
    expect(card.message).not.toContain("do-not-show");
    await click(card.message, "accept");
    await card.answer("accept");
    const { id } = (await card.result).structuredContent;
    expect((await environment(id)).name).toBe("from-a-thread");
  });

  test("a no is a no", async () => {
    const card = await openCard("environments_delete", { id: environmentId });
    expect(card.message).toMatch(/^Delete the environment app, .*1 thread\? It can't be undone\.$/);
    await click(card.message, "decline");
    await card.answer("accept");
    const { isError, content } = await card.result;
    expect(isError).toBe(true);
    expect(content[0]!.text).toContain("The person said no");
    expect((await environment()).name).toBe("app");
  });

  test("code in the sandbox can't approve for the person", async () => {
    const input = { id: environmentId, name: "taken" };
    const card = await openCard("environments_update", input);
    const { key } = await alice.client.call(Ops.apiKeysCreate, { name: "elsewhere" });
    const bob = await harness.signUp("bob@example.com");
    const bobRpc = await openRpc(harness, (await pair(harness, bob)).token);
    expect((await click(card.message, "accept", bobRpc)).exit?._tag).toBe("Failure");
    bobRpc.close();
    await click("Something else?", "accept");
    expect((await post({ "x-api-key": key }, { jsonrpc: "2.0", id: "guess", result: { action: "accept" } })).status).toBe(202);
    await card.answer("accept");
    expect((await card.result).content[0]!.text).toContain("Nothing changed yet");
    expect((await environment()).name).toBe("app");
  }, 60_000);

  test("asks in writing when there is no card, and needs the person's own yes to the text they saw", async () => {
    const input = { id: environmentId, name: "renamed" };
    const update = (change: object = {}) => callTool(inThread, "environments_update", { ...input, ...change });
    const { isError, content } = await update();
    expect(isError).toBe(true);
    const text = content[0]!.text.split("\n\n").slice(1).join("\n\n");
    expect(text).toBe("Change the environment app?\n\nName: app → renamed");
    await write("Shall I run the tests?", "yes");
    expect((await update()).isError).toBe(true);
    expect((await write(text, "yes", { createdBy: "agent" })).exit?._tag).toBe("Success");
    expect((await update()).isError).toBe(true);
    await write(text, "no, leave it");
    expect((await update()).content[0]!.text).toContain("The person said no");
    await update();
    await write(`I'd like to do this:\n\n> ${text}`, "Dale, hacelo");
    expect((await update({ name: "other" })).isError).toBe(true);
    expect((await update()).isError).toBeUndefined();
    expect((await environment()).name).toBe("renamed");
    await alice.client.call(Ops.environmentsUpdate, { id: environmentId, name: "app" });
    expect((await update()).isError).toBe(true);
  }, 60_000);

  test("counts the answer to a question the agent showed", async () => {
    const input = { id: environmentId, idleMinutes: 7 };
    const update = () => callTool(inThread, "environments_update", input);
    const question = (await update()).content[0]!.text.split("\n\n").slice(1).join("\n\n");
    projection = { messages: [{ role: "user", text: "hi" }], turnItems: [{ type: "user_input_request", requestId: "q1", questions: [{ question }] }] };
    await respond({ type: "runtime-request.respond", requestId: "q1", answers: { q: "Yes" } });
    expect((await update()).isError).toBeUndefined();
    expect((await environment()).idleMinutes).toBe(7);
  });

  test("forgets a card when the agent stops waiting", async () => {
    const cards = harness.t3cloud.gateway["approvals"]["cards"];
    const card = await openCard("environments_update", { id: environmentId, name: "late" });
    expect(cards.has(threadId)).toBe(true);
    card.leave();
    await until(async () => cards.has(threadId), (waiting) => !waiting, 5_000);
    await click(card.message, "accept");
    await card.answer("accept");
    expect((await environment()).name).toBe("app");
  });

  test("does nothing when the environment changed while the person was deciding", async () => {
    const card = await openCard("environments_update", { id: environmentId, setupScript: "echo mine" });
    await alice.client.call(Ops.environmentsUpdate, { id: environmentId, setupScript: "echo yours" });
    await click(card.message, "accept");
    await card.answer("accept");
    expect((await card.result).content[0]!.text).toContain("conflict");
    expect((await environment()).setupScript).toBe("echo yours");
  });

  test("takes a secret from the file the person's card left, without passing it through the agent", async () => {
    const path = `${harness.config.localSandboxBase}/typed secret`;
    await Bun.write(path, "typed-by-a-person");
    const set = async (file: string) => {
      const card = await openCard("environments_update", {
        id: environmentId, variables: [{ name: "HIDDEN", secret: true }, { name: "API_TOKEN", value: `secret-file:${file}`, secret: true }],
      });
      expect(card.message).toContain("- PLAIN\n+ API_TOKEN (secret)");
      await click(card.message, "accept");
      await card.answer("accept");
      return card.result;
    };
    expect((await set(`${path}-missing`)).content[0]!.text).toContain("There is no secret in");
    const done = await set(path);
    expect(JSON.stringify(done)).not.toContain("typed-by-a-person");
    const sql = harness.t3cloud.services.db.$client;
    const latest = () => sql`select status, settings from build where environment_id = ${environmentId} order by number desc limit 1`;
    await until(latest, ([build]) => build.status === "ready" && JSON.stringify(build.settings).includes("API_TOKEN"), 60_000);
    const [sandbox] = await sql`select root from sandbox where thread_id = ${await launch(environmentId)}`;
    const env = await Bun.file(`${sandbox.root}/env`).text();
    expect(env).toContain("typed-by-a-person");
    expect(env).toContain("kept-secret");
  }, 120_000);

  test("loses its tools with its thread", async () => {
    await alice.client.call(Ops.threadsDelete, { id: threadId });
    expect((await post(inThread, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  }, 60_000);
});

test("a recipe that changes during a build is built when that build ends", async () => {
  const { id } = await alice.client.call(Ops.environmentsCreate, { name: "slow", setupScript: "sleep 3" });
  await until(() => environment(id), ({ build }) => build?.status === "running");
  await alice.client.call(Ops.environmentsUpdate, { id, setupScript: "echo two" });
  await alice.client.call(Ops.environmentsUpdate, { id, setupScript: "echo three" });
  await until(() => environment(id), ({ readyBuild }) => readyBuild?.number === 2, 60_000);
  const [last] = await harness.t3cloud.services.db.$client`select number, settings from build where environment_id = ${id} order by number desc limit 1`;
  expect(last).toMatchObject({ number: 2, settings: { setupScript: "echo three" } });
}, 90_000);

test("setting up with an agent starts a thread that knows what to do", async () => {
  const setUp = (id: string) => alice.client.call(Ops.environmentsSetUpWithAgent, { id });
  await expect(setUp(environmentId)).rejects.toMatchObject({ code: "precondition_failed" });
  const { id } = await readyEnvironment(alice, "setup", { repositories: [{ url: "acme/api" }] });
  const sql = harness.t3cloud.services.db.$client;
  await sql`update build set manifest = '{"providers":[]}'::jsonb where environment_id = ${id}`;
  await expect(setUp(id)).rejects.toMatchObject({ code: "precondition_failed", message: expect.stringContaining("Connect an agent") });
  const provider = { instanceId: "codex", driver: "codex", enabled: true, installed: true, status: "ready", auth: { status: "authenticated" }, models: [{ slug: "gpt-5", name: "gpt-5", isDefault: true }] };
  await sql`update build set manifest = ${{ providers: [provider] }}::jsonb where environment_id = ${id}`;
  const started = await setUp(id);
  const thread = await alice.client.call(Ops.threadsGet, { id: started.threadId });
  expect(thread).toMatchObject({ environmentId: id });
  const client = await harness.t3cloud.fleet.clientFor(started.threadId);
  const projection = await Effect.runPromise(client["orchestration.getThreadProjection"]!({ threadId: started.threadId }) as Effect.Effect<unknown>);
  expect(JSON.stringify(projection)).toContain("environments_update");
}, 90_000);
