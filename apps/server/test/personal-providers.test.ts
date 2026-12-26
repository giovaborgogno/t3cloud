import * as Effect from "effect/Effect";
import { LOCAL_ACCOUNT, type SandboxProvider } from "../src/sandbox/provider.ts";
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as Ops from "@t3cloud/contract";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";
import { startHarness, until } from "./harness.ts";

const SLOW_TRIP_MS = 500;

function countTrips(provider: SandboxProvider) {
  const done = new Map<string, number>();
  const beforeT3: number[] = [];
  const { exec, writeFile, spawn } = provider;
  const counted = async <T>(ref: string, work: () => Promise<T>) => {
    const trip = (done.get(ref) ?? 0) + 1;
    await Bun.sleep(SLOW_TRIP_MS);
    const result = await work();
    done.set(ref, Math.max(done.get(ref) ?? 0, trip));
    return result;
  };
  provider.exec = (account, ref, ...rest) => counted(ref, () => exec(account, ref, ...rest));
  provider.writeFile = (account, ref, ...rest) => counted(ref, () => writeFile(account, ref, ...rest));
  provider.spawn = async (account, ref, command) => {
    beforeT3.push(done.get(ref) ?? 0);
    await spawn(account, ref, command);
  };
  return {
    beforeT3() {
      Object.assign(provider, { exec, writeFile, spawn });
      return beforeT3;
    },
  };
}

test("one private login serves two T3 launches with one renewal per account and independent thread sandboxes", async () => {
  const h = await startHarness({ T3CLOUD_PERSONAL_PROVIDERS: "1", T3CLOUD_ALLOWED_EMAILS: "owner@example.com,bob@example.com" });
  const bin = mkdtempSync(join(tmpdir(), "t3cloud-providers-"));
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
    const { db, provider: sandbox } = h.t3cloud.services;
    expect(await db.$client`select id from thread`).toHaveLength(0);
    const rows = await db.$client`select secret from provider_account`;
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/sk-ant-|private-refresh|mock\./);
    const local = LOCAL_ACCOUNT;
    const list = () => sandbox.list(local);
    const setups = (await list()).filter((s) => s.metadata.t3cloud === "provider");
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
      const accountCatalog = await rpc.call("server.refreshProviders", { cwd: "/t3cloud/p/" + env.id });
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
      const trips = countTrips(sandbox);
      const third = crypto.randomUUID();
      expect((await rpc.call("orchestration.launchThread", launchPayload(env.id, third), 1, 60_000)).exit?._tag).toBe("Success");
      expect(trips.beforeT3()).toEqual([2]);
      await client.call(Ops.threadsDelete, { id: third });
      const updates = (await subscription).chunks;
      expect(updates[1]).toMatchObject({ type: "providerStatuses" });
      const threadRpc = await h.t3cloud.fleet.clientFor(ids[0]!);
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
    const threads = (await list()).filter((s) => s.metadata.t3cloud === "thread");
    expect(threads).toHaveLength(2);
    expect(readFileSync(join(bin, "renewals"), "utf8")).toBe("1");
    expect(readFileSync(join(bin, "claude-renewals"), "utf8")).toBe("private-refresh-first\n");
    for (const { ref } of threads) {
      const root = sandbox.root(local, ref);
      const lease = readFileSync(join(root, "agents/lease"), "utf8");
      expect(lease).not.toContain("private-refresh");
      expect(JSON.parse(lease).accessToken).toStartWith("mock.");
      expect(existsSync(join(root, "user/.codex/auth.json"))).toBe(false);
      const login = readFileSync(join(root, "user/.claude/.credentials.json"), "utf8");
      expect(login).not.toContain("private-refresh");
      expect(JSON.parse(login).claudeAiOauth).toMatchObject({ accessToken: "sk-ant-oat01-renewed", scopes: ["user:inference", "user:mcp_servers"] });
    }
    const own = join(sandbox.root(local, threads[1]!.ref), "user/.claude/.credentials.json");
    const ownLogin = JSON.stringify({ claudeAiOauth: { accessToken: "own", refreshToken: "own" } });
    writeFileSync(own, ownLogin);
    for (const provider of providers) await auth({ provider, action: "disconnect" });
    expect((await client.call(Ops.providersList, {})).connected).toEqual([]);
    for (const { ref } of threads) {
      const root = sandbox.root(local, ref);
      expect(existsSync(join(root, "agents/lease"))).toBe(false);
      expect(existsSync(join(root, "user/.claude/.credentials.json"))).toBe(ref === threads[1]!.ref);
    }
    expect(readFileSync(own, "utf8")).toBe(ownLogin);
    expect((await list()).filter((s) => s.metadata.t3cloud === "provider")).toHaveLength(0);
    const clean = await openRpc(h, token);
    const id = crypto.randomUUID();
    try {
      const launched = await clean.call("orchestration.launchThread", launchPayload(env.id, id), 1, 60_000);
      expect(launched.exit?._tag).toBe("Success");
      await checkProviders(clean, launched, "unauthenticated");
    } finally {
      clean.close();
    }
    const [awake, asleep] = ids.map((threadId) => join(sandbox.root(local, threads.find((s) => s.metadata.t3cloudThread === threadId)!.ref), "agents/lease"));
    await client.call(Ops.threadsSleep, { id: ids[1]! });
    const { flowId } = await auth({ provider: "codex", action: "start" });
    await until(() => auth({ provider: "codex", flowId, action: "poll" }), (s) => s.phase === "succeeded");
    expect(JSON.parse(readFileSync(awake!, "utf8")).accessToken).toStartWith("mock.");
    expect(existsSync(asleep!)).toBe(false);
    await client.call(Ops.threadsWake, { id: ids[1]! });
    expect(JSON.parse(readFileSync(asleep!, "utf8")).accessToken).toStartWith("mock.");
  } finally {
    process.env.PATH = path;
    await h.close();
    rmSync(bin, { recursive: true, force: true });
  }
}, 180_000);
