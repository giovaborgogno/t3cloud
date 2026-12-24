import * as Effect from "effect/Effect";
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as Ops from "@berth/contract";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";
import { startHarness, until } from "./harness.ts";

test("one private login serves two T3 launches with one renewal per account and independent thread sandboxes", async () => {
  const h = await startHarness({ BERTH_PERSONAL_PROVIDERS: "1", BERTH_ALLOWED_EMAILS: "owner@example.com,bob@example.com" });
  const bin = mkdtempSync(join(tmpdir(), "berth-providers-"));
  const path = process.env.PATH;
  try {
    const fixture = await Bun.file(join(import.meta.dir, "fixtures/provider-cli.mjs")).text();
    for (const cli of ["claude", "codex"]) writeFileSync(join(bin, cli), fixture, { mode: 0o755 });
    process.env.PATH = bin + ":" + path;
    const owner = await h.signUp("owner@example.com");
    const bob = await h.signUp("bob@example.com");
    const { client } = owner;
    const auth = (input: Ops.InputOf<typeof Ops.providersAuth>) => client.call(Ops.providersAuth, input);
    const providers = ["claudeAgent", "codex"] as const;
    const rejected = await auth({ provider: "claudeAgent", action: "start" });
    const pending = { provider: "claudeAgent" as const, flowId: rejected.flowId };
    const pollRejected = () => auth({ ...pending, action: "poll" });
    await until(pollRejected, (s) => s.phase === "waiting", 4000);
    await auth({ ...pending, action: "complete", code: "rejected#code" });
    const failure = await until(pollRejected, (s) => s.phase === "failed", 4000);
    expect(failure.message).toContain("Restart sign-in");
    for (const provider of providers) {
      const { flowId } = await auth({ provider, action: "start" });
      const poll = () => auth({ provider, flowId, action: "poll" });
      expect((await until(poll, (s) => s.phase !== "starting")).phase).toBe("waiting");
      for (const action of ["poll", "cancel", "complete"] as const) {
        await expect(bob.client.call(Ops.providersAuth, { provider, flowId, action })).rejects.toMatchObject({ code: "not_found" });
      }
      if (provider === "claudeAgent") await auth({ provider, flowId, action: "complete", code: "one-time#code" });
      expect(await until(poll, (s) => s.phase !== "waiting" && s.phase !== "verifying")).toEqual({ phase: "succeeded" });
      await bob.client.call(Ops.providersAuth, { provider, action: "disconnect" });
    }
    expect(await bob.client.call(Ops.providersList, {})).toEqual({ enabled: true, connected: [] });
    expect((await client.call(Ops.providersList, {})).connected.toSorted()).toEqual([...providers]);
    expect(await client.call(Ops.credentialsList, {})).toEqual([]);
    const { db, provider: sandbox } = h.berth.services;
    expect(await db.$client`select id from thread`).toHaveLength(0);
    const rows = await db.$client`select secret from provider_account`;
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/sk-ant-|private-refresh|mock\./);
    const list = () => sandbox.list({ provider: "local", apiKey: "" });
    const setups = (await list()).filter((s) => s.metadata.berth === "provider");
    expect(setups).toHaveLength(0);
    const env = await readyEnvironment(owner, "after-login", {
      setupScript: 'test -z "$CLAUDE_CODE_OAUTH_TOKEN" && test ! -e "$HOME/.codex/auth.json" && test ! -e "$HOME/.claude/.credentials.json" && test ! -e ../agents/lease',
    });
    const { token } = await pair(h, owner);
    const rpc = await openRpc(h, token);
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const checkProviders = async (connection: typeof rpc, launch: Awaited<ReturnType<typeof rpc.call>>, status: string) => {
      const cwd = (launch.exit!.value as { projection: { thread: { worktreePath: string } } }).projection.thread.worktreePath;
      const result = await connection.call("server.refreshProviders", { cwd, fresh: true }, 1, 60_000);
      expect(result.exit?._tag).toBe("Success");
      const catalog = result.exit!.value as { providers: { instanceId: string; auth: { status: string } }[] };
      for (const id of providers) expect(catalog.providers.find((p) => p.instanceId === id)?.auth.status).toBe(status);
    };
    try {
      const accountCatalog = await rpc.call("server.refreshProviders", { cwd: "/berth/p/" + env.id });
      const snapshot = accountCatalog.exit!.value as {
        providers: { instanceId: string; auth: { status: string }; models: { slug: string }[] }[];
      };
      expect(snapshot.providers.find((p) => p.instanceId === "codex")?.models.map((m) => m.slug)).toContain("gpt-5");
      expect(snapshot.providers.filter((p) => p.auth.status === "authenticated")).toHaveLength(2);
      const config = await rpc.call("server.getConfig", {});
      expect(JSON.stringify(config.exit?.value)).toContain("Personal model");
      expect(JSON.stringify(config.exit?.value)).not.toMatch(/sk-ant-|private-refresh|mock\./);
      const other = await openRpc(h, (await pair(h, bob)).token);
      try {
        expect(JSON.stringify((await other.call("server.getConfig", {})).exit?.value)).not.toContain("Personal model");
      } finally {
        other.close();
      }
      const subscription = rpc.call("subscribeServerConfig", {}, 2, 75_000);
      const launches = await Promise.all(ids.map((id) => rpc.call("orchestration.launchThread", launchPayload(env.id, id), 1, 60_000)));
      for (const result of launches) expect(result.exit?._tag).toBe("Success");
      const updates = (await subscription).chunks;
      expect(updates[1]).toMatchObject({ type: "providerStatuses" });
      const threadRpc = await h.berth.fleet.clientFor(ids[0]!);
      const settings = await Effect.runPromise(threadRpc["server.getSettings"]!({}) as Effect.Effect<{
        providerInstances: Record<"codex" | "claudeAgent", { driver: string; config: { binaryPath: string } }>;
      }>);
      expect(settings.providerInstances.codex.config.binaryPath).toEndWith("/agents/codex");
      expect(settings.providerInstances.claudeAgent).toMatchObject({ driver: "claudeAgent" });
      expect(settings.providerInstances.claudeAgent.config.binaryPath).toEndWith("/agents/claude");
      await client.call(Ops.threadsSleep, { id: ids[0]! });
      await client.call(Ops.threadsWake, { id: ids[0]! });
      for (const launch of launches) await checkProviders(rpc, launch, "authenticated");
    } finally {
      rpc.close();
    }
    const threads = (await list()).filter((s) => s.metadata.berth === "thread");
    expect(threads).toHaveLength(2);
    expect(readFileSync(join(bin, "renewals"), "utf8")).toBe("1");
    expect(readFileSync(join(bin, "claude-renewals"), "utf8")).toBe("private-refresh-first\n");
    for (const { ref } of threads) {
      const root = sandbox.root(ref);
      const lease = readFileSync(join(root, "agents/lease"), "utf8");
      expect(lease).not.toContain("private-refresh");
      expect(JSON.parse(lease).accessToken).toStartWith("mock.");
      expect(existsSync(join(root, "user/.codex/auth.json"))).toBe(false);
      const login = readFileSync(join(root, "user/.claude/.credentials.json"), "utf8");
      expect(login).not.toContain("private-refresh");
      expect(JSON.parse(login).claudeAiOauth).toMatchObject({ accessToken: "sk-ant-oat01-renewed", scopes: ["user:inference", "user:mcp_servers"] });
      expect(existsSync(join(root, "agents/claude-token"))).toBe(false);
    }
    const own = join(sandbox.root(threads[1]!.ref), "user/.claude/.credentials.json");
    const ownLogin = JSON.stringify({ claudeAiOauth: { accessToken: "own", refreshToken: "own" } });
    writeFileSync(own, ownLogin);
    for (const provider of providers) await auth({ provider, action: "disconnect" });
    expect((await client.call(Ops.providersList, {})).connected).toEqual([]);
    for (const { ref } of threads) {
      const root = sandbox.root(ref);
      expect(existsSync(join(root, "agents/lease"))).toBe(false);
      expect(existsSync(join(root, "user/.claude/.credentials.json"))).toBe(ref === threads[1]!.ref);
    }
    expect(readFileSync(own, "utf8")).toBe(ownLogin);
    expect((await list()).filter((s) => s.metadata.berth === "provider")).toHaveLength(0);
    const clean = await openRpc(h, token);
    const id = crypto.randomUUID();
    try {
      const launched = await clean.call("orchestration.launchThread", launchPayload(env.id, id), 1, 60_000);
      expect(launched.exit?._tag).toBe("Success");
      await checkProviders(clean, launched, "unauthenticated");
    } finally {
      clean.close();
    }
  } finally {
    process.env.PATH = path;
    await h.close();
    rmSync(bin, { recursive: true, force: true });
  }
}, 180_000);

test("an existing sandbox-backed Codex account still renews without a new sign-in", async () => {
  const h = await startHarness({ BERTH_PERSONAL_PROVIDERS: "1" });
  try {
    const { client, userId } = await h.signUp("existing@example.com");
    const organizationId = (await client.call(Ops.accountGet, {})).organization.id;
    const { db, keys, provider } = h.berth.services;
    const account = { provider: "local" as const, apiKey: "" };
    const id = crypto.randomUUID();
    const create = (metadata: Record<string, string>) => provider.create(account, {
      source: { kind: "template", name: "test" }, metadata, network: { allowOut: null },
    });
    const setup = await create({ berth: "provider", berthOrganization: organizationId, berthLogin: id });
    const ref = await create({ berth: "thread" });
    const cipher = await keys.cipher(organizationId);
    const secret = cipher.seal(setup, JSON.stringify([organizationId, userId, "codex"]));
    await db.$client`insert into provider_account (id, organization_id, user_id, provider, secret)
      values (${id}, ${organizationId}, ${userId}, 'codex', ${secret})`;
    await provider.writeFile(account, setup, join(provider.root(setup), "setup.mjs"),
      'console.log(JSON.stringify({accessToken:"legacy",chatgptAccountId:"one",chatgptPlanType:"pro",expiresAt:Date.now()+3600000}))');
    await provider.pause(account, setup);
    await h.berth.fleet.providers.update({ owner: { organizationId, userId }, id, ref, expiresAt: 0 }, account);
    expect(await provider.state(account, setup)).toBe("paused");
    expect(JSON.parse(readFileSync(join(provider.root(ref), "agents/lease"), "utf8")).accessToken).toBe("legacy");
    expect((await client.call(Ops.providersList, {})).connected).toEqual(["codex"]);
    await client.call(Ops.providersAuth, { provider: "codex", action: "disconnect" });
    expect(await provider.state(account, setup)).toBe("gone");
  } finally {
    await h.close();
  }
}, 90_000);

test("a Claude token saved before the full login keeps working and is replaced by a new sign-in", async () => {
  const h = await startHarness({ BERTH_PERSONAL_PROVIDERS: "1" });
  try {
    const { client, userId } = await h.signUp("claude@example.com");
    const organizationId = (await client.call(Ops.accountGet, {})).organization.id;
    const { db, keys, provider } = h.berth.services;
    const account = { provider: "local" as const, apiKey: "" };
    const ref = await provider.create(account, {
      source: { kind: "template", name: "test" }, metadata: { berth: "thread" }, network: { allowOut: null },
    });
    const root = provider.root(ref);
    const binding = { owner: { organizationId, userId }, ref, expiresAt: 0 };
    const cipher = await keys.cipher(organizationId);
    const seal = (secret: string) => cipher.seal(secret, JSON.stringify([organizationId, userId, "claudeAgent"]));
    await db.$client`insert into provider_account (id, organization_id, user_id, provider, secret)
      values (${crypto.randomUUID()}, ${organizationId}, ${userId}, 'claudeAgent', ${seal("sk-ant-oat01-old")})`;
    await provider.exec(account, ref, "mkdir agents && touch agents/claude && chmod 700 agents/claude");
    await h.berth.fleet.providers.updateClaude(binding, account);
    expect(readFileSync(join(root, "agents/claude-token"), "utf8")).toBe("sk-ant-oat01-old");
    const login = { accessToken: "sk-ant-oat01-new", refreshToken: "private-refresh", expiresAt: Date.now() + 3_600_000, scopes: ["user:inference"] };
    await db.$client`update provider_account set secret = ${seal("claude-file-v1:" + JSON.stringify(login))} where user_id = ${userId}`;
    await h.berth.fleet.providers.updateClaude({ ...binding, expiresAt: 0 }, account);
    expect(existsSync(join(root, "agents/claude-token"))).toBe(false);
    expect(readFileSync(join(root, "agents/claude"), "utf8")).toContain("unset CLAUDE_CODE_OAUTH_TOKEN");
    expect(JSON.parse(readFileSync(join(root, "user/.claude/.credentials.json"), "utf8")).claudeAiOauth.accessToken).toBe("sk-ant-oat01-new");
  } finally {
    await h.close();
  }
}, 90_000);
