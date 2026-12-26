import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ops from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import { threadToken } from "../src/mcp/thread-token.ts";
import { headersToProvider } from "../src/relay/relay.ts";
import { relayable, relayedEnv } from "../src/relay/sandbox.ts";
import { MODEL_TOKEN_PREFIX, modelToken } from "../src/relay/token.ts";
import { serve } from "../src/server.ts";
import { modelUpstream } from "./fixtures/model-upstream.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import type { RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

const KEYS = {
  ANTHROPIC_API_KEY: "sk-ant-real-organization-key",
  OPENAI_API_KEY: "sk-proj-real-organization-key",
  OPENROUTER_API_KEY: "sk-or-real-organization-key",
};

const upstream = modelUpstream();
let harness: Harness;
let alice: Member;
let rpc: RawRpc;
let environment: Ops.OutputOf<typeof Ops.environmentsGet>;
let thread: { id: string; root: string; env: string; token: string };

const sql = () => harness.t3cloud.services.db.$client;
const variable = (env: string, name: string) => new RegExp(`^export ${name}='(.*)'$`, "m").exec(env)?.[1];
const launch = async (projectId: string) => {
  const id = crypto.randomUUID();
  const { exit } = await rpc.call("orchestration.launchThread", launchPayload(projectId, id), 1, 60_000);
  expect(exit?._tag).toBe("Success");
  const [row] = await sql()`select root from sandbox where thread_id = ${id}`;
  const env = readFileSync(join(row.root, "env"), "utf8");
  return { id, root: row.root as string, env, token: variable(env, "OPENAI_API_KEY")! };
};
const relay = (path: string, init: RequestInit & { token?: string } = {}) =>
  fetch(`${harness.url}/t3cloud/models${path}`, {
    method: "POST",
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${init.token ?? thread.token}`, ...(init.headers as Record<string, string>) },
  });
const messages = (body: object = {}, init: RequestInit & { token?: string } = {}) => relay("/anthropic/v1/messages", { body: JSON.stringify(body), ...init });

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open", T3CLOUD_PREWARM: "0" }, upstream.origins);
  alice = await harness.signUp("alice@example.com");
  for (const [name, value] of Object.entries(KEYS)) await alice.client.call(Ops.credentialsSet, { name, value });
  environment = await readyEnvironment(alice, "app", {
    setupScript: [
      'printf %s "$OPENAI_API_KEY" > build-token',
      'mkdir -p "$HOME/.codex" && printf \'{"OPENAI_API_KEY":"%s"}\' "$OPENAI_API_KEY" > "$HOME/.codex/auth.json"',
      'echo "the token is $OPENAI_API_KEY"',
      'curl -sS -o relayed -H "x-api-key: $ANTHROPIC_API_KEY" -d "{}" "$ANTHROPIC_BASE_URL/v1/messages"',
    ].join("\n"),
  });
  rpc = await openRpc(harness, (await pair(harness, alice)).token);
  thread = await launch(environment.id);
}, 120_000);

afterAll(async () => {
  rpc?.close();
  await harness?.close();
  upstream.stop();
}, 60_000);

beforeEach(() => void upstream.requests.splice(0));

describe("what a sandbox gets", () => {
  test("a thread gets a token and base URLs, never a real key", () => {
    for (const [name, key] of Object.entries(KEYS)) {
      expect(thread.env).not.toContain(key);
      expect(variable(thread.env, name)).toStartWith(MODEL_TOKEN_PREFIX);
    }
    expect(variable(thread.env, "ANTHROPIC_BASE_URL")).toBe(`${harness.url}/t3cloud/models/anthropic`);
    expect(variable(thread.env, "OPENAI_BASE_URL")).toBe(`${harness.url}/t3cloud/models/openai/v1`);
    const { stdout } = Bun.spawnSync(["grep", "-rlE", Object.values(KEYS).join("|"), thread.root]);
    expect(String(stdout)).toBe("");
  });

  test("a build uses the relay, and its token ends with it and is not in its snapshot or log", async () => {
    const workspace = join(thread.root, "t", thread.id, "workspace");
    expect(readFileSync(join(workspace, "relayed"), "utf8")).toContain("message_start");
    const token = readFileSync(join(workspace, "build-token"), "utf8");
    expect(token).toStartWith(MODEL_TOKEN_PREFIX);
    expect(token).not.toBe(thread.token);
    expect((await messages({}, { token })).status).toBe(401);
    expect(existsSync(join(thread.root, "user/.codex/auth.json"))).toBe(false);
    const [{ snapshot_ref: snapshot }] = await sql()`select snapshot_ref from build where id = ${environment.build!.id}`;
    const files = join(harness.config.localSandboxBase, "snapshots", snapshot, "fs");
    expect(existsSync(join(files, "env"))).toBe(false);
    expect(existsSync(join(files, "relay"))).toBe(false);
    const { stdout } = Bun.spawnSync(["grep", "-rl", MODEL_TOKEN_PREFIX, files]);
    expect(String(stdout).trim().split("\n")).toEqual([join(files, "build/workspace/build-token")]);
    const { lines } = await alice.client.call(Ops.buildsLogs, { id: environment.build!.id }) as unknown as { lines: { text: string }[] };
    const log = lines.map(({ text }) => text).join("\n");
    expect(log).toContain("the token is ••••••");
    expect(log).not.toContain("The build sandbox received model API keys directly");
  });

  test("a person's variable wins, and their own base URL leaves both alone", async () => {
    const own = await readyEnvironment(alice, "own-variables", {
      variables: [
        { name: "ANTHROPIC_API_KEY", value: "sk-ant-from-the-project", secret: true },
        { name: "OPENAI_BASE_URL", value: "https://gateway.example/v1", secret: false },
      ],
    });
    const { env } = await launch(own.id);
    expect(variable(env, "ANTHROPIC_API_KEY")).toBe("sk-ant-from-the-project");
    expect(variable(env, "ANTHROPIC_BASE_URL")).toBeUndefined();
    expect(variable(env, "OPENAI_API_KEY")).toBe(KEYS.OPENAI_API_KEY);
    expect(variable(env, "OPENAI_BASE_URL")).toBe("https://gateway.example/v1");
    expect(variable(env, "OPENROUTER_API_KEY")).toStartWith(MODEL_TOKEN_PREFIX);
  }, 90_000);

  test("a build that can't reach the relay gets the keys as before and says so", async () => {
    const { fleet } = harness.t3cloud;
    const offers = fleet.offersThreadTools;
    fleet.offersThreadTools = () => false;
    try {
      const direct = await readyEnvironment(alice, "direct", { setupScript: "true" });
      const { lines } = await alice.client.call(Ops.buildsLogs, { id: direct.build!.id }) as unknown as { lines: { text: string }[] };
      expect(lines.map(({ text }) => text).join("\n")).toContain("The build sandbox received model API keys directly");
      const { env } = await launch(direct.id);
      expect(variable(env, "ANTHROPIC_API_KEY")).toBe(KEYS.ANTHROPIC_API_KEY);
      expect(variable(env, "ANTHROPIC_BASE_URL")).toBeUndefined();
    } finally {
      fleet.offersThreadTools = offers;
    }
  }, 90_000);

  test("a build that reached the relay never falls back, whatever its sandbox answers", async () => {
    const { provider } = harness.t3cloud.services;
    const exec = provider.exec;
    provider.exec = (account, ref, command, options) => exec.call(provider, account, ref, command.includes("/healthz") ? "true" : command, options);
    try {
      expect((await launch(environment.id)).token).toStartWith(MODEL_TOKEN_PREFIX);
    } finally {
      provider.exec = exec;
    }
  }, 60_000);

  test("only organization credentials without a base URL are relayed", () => {
    const all = new Set(Object.keys(KEYS));
    expect(relayable(KEYS, all)).toEqual(["anthropic", "openai", "openrouter"]);
    expect(relayable(KEYS, new Set(["OPENAI_API_KEY"]))).toEqual(["openai"]);
    expect(relayable({ ...KEYS, ANTHROPIC_BASE_URL: "x", OPENCODE_CONFIG_CONTENT: "{}" }, all)).toEqual(["openai"]);
    const env = relayedEnv({ ...KEYS, OTHER: "1" }, ["openrouter"], "https://t3cloud.example", "token");
    expect(env).toMatchObject({ OPENAI_API_KEY: KEYS.OPENAI_API_KEY, OPENROUTER_API_KEY: "token", OTHER: "1" });
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({
      provider: { openrouter: { options: { baseURL: "https://t3cloud.example/t3cloud/models/openrouter/v1" } } },
    });
  });
});

describe("the relay", () => {
  test("swaps the token for the key and drops what the client may not choose", async () => {
    const response = await messages({ hello: 1 }, { headers: {
      "x-api-key": thread.token, "anthropic-version": "2023-06-01", "anthropic-beta": "a,b", cookie: "c=1", "x-forwarded-for": "1.2.3.4",
      "openai-organization": "org-other", "x-hop-one": "1", connection: "x-hop-one",
    } });
    expect(response.status).toBe(200);
    expect(response.headers.get("request-id")).toBe("req_1");
    for (const name of ["set-cookie", "x-hop"]) expect(response.headers.get(name)).toBeNull();
    expect(await response.text()).toContain("message_stop");
    const [seen] = upstream.requests;
    expect(seen).toMatchObject({ method: "POST", path: "/anthropic/v1/messages", body: '{"hello":1}' });
    expect(seen!.headers).toMatchObject({ "x-api-key": KEYS.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "anthropic-beta": "a,b" });
    for (const name of ["authorization", "cookie", "x-forwarded-for", "openai-organization"]) expect(seen!.headers[name]).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain(thread.token);
  });

  test("headers named by Connection stay behind", () => {
    const headers = headersToProvider(new Headers({ connection: "keep-alive, X-Hop-One", "x-hop-one": "1", "x-kept": "1", te: "trailers" }), ["x-api-key", "k"]);
    expect(Object.fromEntries(headers)).toEqual({ "accept-encoding": "identity", "x-kept": "1", "x-api-key": "k" });
  });

  test("answers each provider with its own key", async () => {
    expect((await relay("/openai/v1/responses", { body: "{}" })).status).toBe(200);
    expect((await relay("/openrouter/v1/chat/completions", { body: "{}" })).status).toBe(200);
    expect((await relay("/anthropic/messages?beta=true", { body: "{}" })).status).toBe(200);
    expect((await relay("/openai/v1/models", { method: "GET" })).status).toBe(200);
    expect(upstream.requests.map(({ path, headers }) => [path, headers.authorization ?? headers["x-api-key"]])).toEqual([
      ["/openai/v1/responses", `Bearer ${KEYS.OPENAI_API_KEY}`],
      ["/openrouter/v1/chat/completions", `Bearer ${KEYS.OPENROUTER_API_KEY}`],
      ["/anthropic/v1/messages?beta=true", KEYS.ANTHROPIC_API_KEY],
      ["/openai/v1/models", `Bearer ${KEYS.OPENAI_API_KEY}`],
    ]);
  });

  test("denies every other path and method", async () => {
    const denied: [string, string][] = [
      ["GET", "/anthropic/v1/organizations/me"], ["GET", "/anthropic/v1/organizations/api_keys"], ["POST", "/anthropic/v1/files"], ["GET", "/anthropic/v1/messages"],
      ["POST", "/anthropic/v1/messages/batches"], ["HEAD", "/anthropic/api/hello"], ["DELETE", "/openai/v1/models/x"], ["GET", "/openai/v1/files"],
      ["GET", "/openai/v1/responses/resp_1"], ["GET", "/openai/v1/organization/costs"], ["POST", "/openai/v1/responses/%2e%2e/files"],
      ["POST", "/openai/v1/responses/"], ["POST", "/openai//v1/responses"], ["GET", "/openrouter/v1/credits"], ["GET", "/openrouter/v1/key"], ["GET", "/openrouter/v1/models/user"],
      ["POST", "/google/v1/messages"], ["POST", "/constructor/v1/messages"], ["GET", "/"],
    ];
    for (const [method, path] of denied) expect({ method, path, status: (await relay(path, { method })).status }).toEqual({ method, path, status: 404 });
    expect((await relay("/openai/v1/responses", { method: "GET", headers: { upgrade: "websocket", connection: "Upgrade" } })).status).toBe(426);
    expect(upstream.requests).toEqual([]);
  });

  test("streams as the provider answers", async () => {
    const response = await messages({ scenario: "paused", id: "streamed" });
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: first\n\n");
    upstream.resume("streamed");
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: second\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  test("a client that hangs up ends the request at the provider", async () => {
    const hangUp = new AbortController();
    const response = await messages({ scenario: "paused", id: "abandoned" }, { signal: hangUp.signal });
    await response.body!.getReader().read();
    hangUp.abort();
    expect(await until(async () => upstream.requests[0]!.aborted, Boolean, 5000)).toBe(true);
  });

  test("a silent answer outlives the server's idle timeout", async () => {
    const port = Number(new URL(harness.url).port) + 1;
    const fiber = serve(harness.t3cloud, port, "127.0.0.1", 1);
    try {
      const url = `http://127.0.0.1:${port}/t3cloud/models/anthropic/v1/messages`;
      const ask = () => fetch(url, { method: "POST", headers: { "x-api-key": thread.token }, body: '{"scenario":"paused","id":"silent"}' });
      const response = await until(() => ask().catch(() => null), (answer) => answer !== null, 5000);
      const reader = response!.body!.getReader();
      await reader.read();
      await Bun.sleep(9000);
      upstream.resume("silent");
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: second\n\n");
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber));
    }
  }, 40_000);

  test("passes errors on without the key", async () => {
    const limited = await messages({ scenario: "overloaded" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("7");
    expect(limited.headers.get("x-echo")).toBeNull();
    expect(await limited.json()).toEqual({ error: { message: "slow down, ••••••" } });
    const refused = await messages({ scenario: "bad-key" });
    expect(refused.status).toBe(401);
    const text = await refused.text();
    expect(text).toContain("rejected the API key saved in t3cloud");
    expect(text).not.toContain(KEYS.ANTHROPIC_API_KEY.slice(-4));
    const redirected = await messages({ scenario: "redirect" });
    expect(redirected.status).toBe(502);
    expect(redirected.headers.get("location")).toBeNull();
  });

  test("refuses a request that is too large", async () => {
    const chunk = new Uint8Array(8 * 1024 * 1024);
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (sent++ < 7) controller.enqueue(chunk);
        else controller.close();
      },
    });
    expect((await relay("/anthropic/v1/messages", { body })).status).toBe(413);
    expect(upstream.requests).toEqual([]);
  }, 20_000);

  test("a replaced key is used at once, and a removed one ends the relay", async () => {
    await alice.client.call(Ops.credentialsSet, { name: "OPENROUTER_API_KEY", value: "sk-or-replaced" });
    await relay("/openrouter/v1/models", { method: "GET" });
    expect(upstream.requests[0]!.headers.authorization).toBe("Bearer sk-or-replaced");
    await alice.client.call(Ops.credentialsDelete, { name: "OPENROUTER_API_KEY" });
    expect((await relay("/openrouter/v1/models", { method: "GET" })).status).toBe(401);
    expect(upstream.requests).toHaveLength(1);
    await alice.client.call(Ops.credentialsSet, { name: "OPENROUTER_API_KEY", value: KEYS.OPENROUTER_API_KEY });
  });
});

describe("the token", () => {
  test("works nowhere else, and nothing else works on the relay", async () => {
    const { token } = thread;
    const attempts = [
      ["GET", "/t3cloud/v1/credentials"], ["GET", "/t3cloud/v1/environments"], ["GET", "/t3cloud/v1/account"], ["POST", "/t3cloud/mcp"], ["POST", "/mcp"],
      ["POST", "/api/auth/websocket-ticket/rpc"],
    ] as const;
    for (const headers of [{ authorization: `Bearer ${token}` }, { "x-api-key": token }] as Record<string, string>[])
      for (const [method, path] of attempts) {
        const { status } = await fetch(harness.url + path, { method, headers: { "content-type": "application/json", ...headers }, ...(method === "POST" ? { body: "{}" } : {}) });
        expect({ path, refused: status === 401 || status === 403 }).toEqual({ path, refused: true });
      }
    const { key } = await alice.client.call(Ops.apiKeysCreate, { name: "laptop" });
    const [payload, signature] = token.slice(MODEL_TOKEN_PREFIX.length).split(".");
    const forged = `${MODEL_TOKEN_PREFIX}${payload}.${signature!.slice(0, -2)}xx`;
    for (const other of [key, alice.bearer, threadToken(harness.t3cloud.services, thread.id), forged, MODEL_TOKEN_PREFIX, "nope"])
      expect((await messages({}, { token: other })).status).toBe(401);
    expect((await fetch(`${harness.url}/t3cloud/models/anthropic/v1/messages`, { method: "POST", headers: { cookie: alice.cookie } })).status).toBe(401);
    expect(upstream.requests).toEqual([]);
  });

  test("is not in the database", async () => {
    const { db } = harness.t3cloud.services;
    const stored = JSON.stringify([await db.select().from(schema.sandbox), await db.select().from(schema.build), await db.select().from(schema.buildLog)]);
    expect(stored).not.toContain(MODEL_TOKEN_PREFIX);
  });

  test("an open answer does not keep a finished thread awake; the token sleeps, wakes and ends with its sandbox", async () => {
    const { db } = harness.t3cloud.services;
    const { id, token } = await launch(environment.id);
    const answer = await messages({ scenario: "paused", id: "idle" }, { token });
    const busy = setInterval(() => void messages({}, { token }).then((response) => response.text()).catch(() => undefined), 500);
    try {
      await db.update(schema.environment).set({ idleMs: 1000 }).where(eq(schema.environment.id, environment.id));
      await until(async () => harness.t3cloud.fleet.isAwake(id), (awake) => !awake, 30_000);
    } finally {
      clearInterval(busy);
      await db.update(schema.environment).set({ idleMs: 300_000 }).where(eq(schema.environment.id, environment.id));
    }
    await until(async () => (await messages({}, { token })).status, (status) => status === 401, 10_000);
    upstream.resume("idle");
    await answer.text();
    await alice.client.call(Ops.threadsWake, { id });
    expect((await messages({}, { token })).status).toBe(200);
    await alice.client.call(Ops.threadsDelete, { id });
    expect((await messages({}, { token })).status).toBe(401);
  }, 90_000);

  test("names one organization, so a sandbox of another one does not pass", async () => {
    const [row] = await sql()`select id from sandbox where thread_id = ${thread.id}`;
    const token = modelToken(harness.t3cloud.services, { organizationId: "another", sandboxId: row.id });
    expect((await messages({}, { token })).status).toBe(401);
  });
});
