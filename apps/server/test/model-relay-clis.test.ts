import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Ops from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import { claudePrefix } from "../src/core/provider-login.ts";
import { setUpModels } from "../src/relay/sandbox.ts";
import { MODEL_TOKEN_PREFIX } from "../src/relay/token.ts";
import { LOCAL_ACCOUNT } from "../src/sandbox/provider.ts";
import { purpose } from "../src/vault/vault.ts";
import { ANSWER, modelUpstream } from "./fixtures/model-upstream.ts";
import { startHarness, until, type Harness } from "./harness.ts";
import type { RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

const KEYS = { ANTHROPIC_API_KEY: "sk-ant-real-key", OPENAI_API_KEY: "sk-proj-real-key", OPENROUTER_API_KEY: "sk-or-real-key" };
const NO_WAY_OUT = [
  ...["HTTPS_PROXY", "https_proxy"].map((name) => ({ name, value: "http://127.0.0.1:9", secret: false })),
  ...["NO_PROXY", "no_proxy"].map((name) => ({ name, value: "127.0.0.1,localhost", secret: false })),
  { name: "OPENCODE_DISABLE_MODELS_FETCH", value: "1", secret: false },
];
const has = (cli: string) => Bun.which(cli) !== null;

const upstream = modelUpstream();
let harness: Harness;
let rpc: RawRpc;
let environmentId: string;
let organizationId: string;
let userId: string;
let sandbox: { ref: string; root: string };

const startSandbox = async () => {
  const threadId = crypto.randomUUID();
  expect((await rpc.call("orchestration.launchThread", launchPayload(environmentId, threadId), 1, 60_000)).exit?._tag).toBe("Success");
  const [row] = await harness.t3cloud.services.db.$client`select provider_ref, root from sandbox where thread_id = ${threadId}`;
  return { ref: row.provider_ref as string, root: row.root as string };
};
const run = async (command: string) => {
  const { stdout, stderr } = await harness.t3cloud.services.provider.exec(LOCAL_ACCOUNT, sandbox.ref, `. ${sandbox.root}/env; ${command}`, { timeoutMs: 45_000 });
  return stdout + stderr;
};
const asked = () => [...new Set(upstream.requests.map(({ method, path }) => `${method} ${path}`))];
const keysUsed = () => [...new Set(upstream.requests.map(({ headers }) => headers["x-api-key"] ?? headers.authorization))];

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open", T3CLOUD_PREWARM: "0", T3CLOUD_PERSONAL_PROVIDERS: "1" }, upstream.origins);
  const alice = await harness.signUp("alice@example.com");
  organizationId = (await alice.client.call(Ops.accountGet, {})).organization.id;
  for (const [name, value] of Object.entries(KEYS)) await alice.client.call(Ops.credentialsSet, { name, value });
  environmentId = (await readyEnvironment(alice, "app", { providers: ["claudeAgent", "codex", "opencode"], variables: NO_WAY_OUT })).id;
  rpc = await openRpc(harness, (await pair(harness, alice)).token);
  userId = alice.userId;
  sandbox = await startSandbox();
}, 120_000);

afterAll(async () => {
  rpc?.close();
  await harness?.close();
  upstream.stop();
}, 60_000);

beforeEach(() => void upstream.requests.splice(0));

describe("the installed CLIs answer through the relay", () => {
  test.skipIf(!has("claude"))("claude", async () => {
    expect(await run("claude -p hi </dev/null")).toContain(ANSWER);
    expect(asked()).toContain("POST /anthropic/v1/messages?beta=true");
    expect(keysUsed()).toEqual([KEYS.ANTHROPIC_API_KEY]);
  }, 60_000);

  test.skipIf(!has("codex"))("codex, without trying a WebSocket", async () => {
    const said = await run("codex exec --skip-git-repo-check hi </dev/null");
    expect(said).toContain(ANSWER);
    expect(said).not.toContain("WebSocket");
    expect(asked()).toEqual(["POST /openai/v1/responses"]);
    expect(keysUsed()).toEqual([`Bearer ${KEYS.OPENAI_API_KEY}`]);
  }, 60_000);

  for (const [model, path, key] of [
    ["anthropic/claude-sonnet-5-5", "POST /anthropic/v1/messages", KEYS.ANTHROPIC_API_KEY],
    ["openai/gpt-5.4", "POST /openai/v1/responses", `Bearer ${KEYS.OPENAI_API_KEY}`],
    ["openrouter/anthropic/claude-sonnet-5", "POST /openrouter/v1/chat/completions", `Bearer ${KEYS.OPENROUTER_API_KEY}`],
  ] as const)
    test.skipIf(!has("opencode"))(`opencode with ${model}`, async () => {
      expect(await run(`opencode run -m ${model} hi </dev/null`)).toContain(ANSWER);
      expect(asked()).toEqual([path]);
      expect(keysUsed()).toEqual([key]);
    }, 60_000);

  for (const [cli, instanceId, model] of [["codex", "codex", "gpt-5.4"], ["claude", "claudeAgent", "claude-sonnet-5-6"]] as const)
    test.skipIf(!has(cli))(`a T3 Code turn with ${cli}`, async () => {
      const threadId = crypto.randomUUID();
      const { exit } = await rpc.call("orchestration.launchThread", {
        ...launchPayload(environmentId, threadId), modelSelection: { instanceId, model }, runtimeMode: "full-access",
        initialMessage: { text: "hi", attachments: [] },
      }, 1, 60_000);
      expect(exit?._tag).toBe("Success");
      const client = await harness.t3cloud.fleet.clientFor(threadId);
      const projection = () => Effect.runPromise(client["orchestration.getThreadProjection"]!({ threadId }) as Effect.Effect<unknown>);
      expect(JSON.stringify(await until(projection, (state) => JSON.stringify(state).includes(ANSWER), 45_000))).toContain(ANSWER);
      expect(keysUsed()).toEqual([cli === "codex" ? `Bearer ${KEYS.OPENAI_API_KEY}` : KEYS.ANTHROPIC_API_KEY]);
    }, 120_000);
});

describe("the launchers leave a person's own sign-in alone", () => {
  const show = 'echo "key=$ANTHROPIC_API_KEY base=$ANTHROPIC_BASE_URL args=$*"';
  const fake = (name: string) => {
    const path = join(sandbox.root, `fake-${name}`);
    writeFileSync(path, `#!/bin/sh\n${show}\n`);
    chmodSync(path, 0o755);
    return `export T3CLOUD_RELAY_${name.toUpperCase()}=${path};`;
  };

  test("claude goes straight to Anthropic without the relay's token", async () => {
    const claude = fake("claude");
    expect(await run(`${claude} claude x`)).toMatch(new RegExp(`key=${MODEL_TOKEN_PREFIX}\\S+ base=${harness.url}/t3cloud/models/anthropic args=x`));
    expect(await run(`${claude} unset ANTHROPIC_API_KEY; claude x`)).toBe("key= base= args=x\n");
    expect(await run(`${claude} unset ANTHROPIC_BASE_URL; claude x`)).toContain(`base=${harness.url}/t3cloud/models/anthropic args=x`);
    expect(await run(`${claude} export ANTHROPIC_API_KEY=own ANTHROPIC_BASE_URL=https://gateway.example; claude x`)).toBe("key=own base=https://gateway.example args=x\n");
  });

  test("codex keeps its login, its provider and its own key", async () => {
    const codex = fake("codex");
    const home = join(sandbox.root, "codex-home");
    const codexArgs = async (files: Record<string, string>, before = "") => {
      rmSync(home, { recursive: true, force: true });
      mkdirSync(home);
      for (const [name, content] of Object.entries(files)) writeFileSync(join(home, name), content);
      return /args=(.*)/.exec(await run(`${codex} export CODEX_HOME=${home}; ${before} codex app-server`))![1]!;
    };
    expect(await codexArgs({})).toContain('model_provider="t3cloud"');
    expect(await codexArgs({ "config.toml": 'model = "gpt-5.4"\n' })).toContain('model_provider="t3cloud"');
    expect(await codexArgs({ "auth.json": `{"OPENAI_API_KEY":"${MODEL_TOKEN_PREFIX}old"}` })).toContain('model_provider="t3cloud"');
    expect(await codexArgs({ "auth.json": '{"tokens":{"access_token":"x"}}' })).toBe("app-server");
    expect(await codexArgs({ "config.toml": 'model_provider = "mine"\n' })).toBe("app-server");
    expect(await codexArgs({}, "unset OPENAI_API_KEY;")).toBe("app-server");
    expect(await codexArgs({}, "export OPENAI_API_KEY=own;")).toBe("app-server");
  });

  test("T3 Code does not see a custom endpoint next to a personal Claude account", async () => {
    const [row] = await harness.t3cloud.services.db.$client`select id from sandbox where provider_ref = ${sandbox.ref}`;
    const { env, profile } = await setUpModels(harness.t3cloud.services, LOCAL_ACCOUNT, {
      id: row.id, organizationId, ref: sandbox.ref, env: { ...KEYS }, fromOrganization: new Set(Object.keys(KEYS)), ownClaude: true, reaches: async () => true,
    });
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toStartWith(MODEL_TOKEN_PREFIX);
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!).provider.anthropic.options.baseURL).toBe(`${harness.url}/t3cloud/models/anthropic/v1`);
    expect(profile).toContain("T3CLOUD_RELAY_CLAUDE");
  });

  test("personal accounts next to the organization's keys run without the relay, and it takes over when they leave", async () => {
    const { db, keys } = harness.t3cloud.services;
    const cipher = await keys.cipher(organizationId);
    const owner = { organizationId, userId };
    const expiresAt = Date.now() + 86_400_000;
    const accounts = {
      claudeAgent: claudePrefix + JSON.stringify({ accessToken: "sk-ant-oat01-personal", refreshToken: "r", expiresAt, scopes: ["user:inference"] }),
      codex: "{}",
    };
    for (const provider of ["claudeAgent", "codex"] as const) {
      const [row] = await db.insert(schema.providerAccount).values({
        ...owner, provider, models: [], secret: cipher.seal(accounts[provider], purpose.providerAccount(owner, provider)),
      }).returning();
      if (provider === "codex") harness.t3cloud.fleet.providers["leases"].set(row!.id, { accessToken: "personal", chatgptAccountId: "one", chatgptPlanType: "pro", expiresAt });
    }
    const shared = sandbox;
    try {
      sandbox = await startSandbox();
      const env = readFileSync(join(sandbox.root, "env"), "utf8");
      expect(env).not.toContain("ANTHROPIC_BASE_URL=");
      expect(env).not.toContain(KEYS.ANTHROPIC_API_KEY);
      const [claude, codex] = [fake("claude"), fake("codex")];
      const agents = join(sandbox.root, "agents");
      expect(await run(`${claude} ${agents}/claude x`)).toBe("key= base= args=x\n");
      expect(await run(`${codex} ${agents}/codex exec x`)).toContain("args=exec x\n");
      rmSync(join(agents, "lease"));
      rmSync(join(sandbox.root, "user/.claude/.credentials.json"));
      expect(await run(`${claude} ${agents}/claude x`)).toMatch(new RegExp(`key=${MODEL_TOKEN_PREFIX}\\S+ base=${harness.url}/t3cloud/models/anthropic args=x`));
      expect(await run(`${codex} ${agents}/codex exec x`)).toContain('model_provider="t3cloud"');
    } finally {
      sandbox = shared;
      await db.delete(schema.providerAccount);
    }
  }, 90_000);

  test("reading the environment twice does not make a launcher call itself", async () => {
    const again = `. ${sandbox.root}/env; echo "$T3CLOUD_RELAY_CODEX"`;
    expect(await run(again)).not.toContain("/relay/");
    expect(await run(`unset T3CLOUD_RELAY_CODEX; ${again}`)).not.toContain("/relay/");
    expect(readFileSync(join(sandbox.root, "env"), "utf8")).toContain("T3CLOUD_RELAY_CODEX");
  });
});
