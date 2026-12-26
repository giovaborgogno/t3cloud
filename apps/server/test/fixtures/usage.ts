import * as Ops from "@t3cloud/contract";
import { startHarness, until } from "../harness.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "../t3.ts";

export async function startUsage() {
  const harness = await startHarness();
  const alice = await harness.signUp("alice@example.com");
  const organizationId = (await alice.client.call(Ops.accountGet, {})).organization.id;
  const environmentId = (await readyEnvironment(alice, "app")).id;
  await until(() => alice.client.call(Ops.environmentsGet, { id: "default" }), ({ build }) => build?.status === "ready");
  const rpc = await openRpc(harness, (await pair(harness, alice)).token);
  const { fleet, services } = harness.t3cloud;
  const sql = () => services.db.$client;
  const setLimits = (input: Ops.InputOf<typeof Ops.usageSetLimits>) => alice.client.call(Ops.usageSetLimits, input);
  return {
    harness, alice, fleet, sql, environmentId, setLimits,
    owner: { organizationId, userId: alice.userId, environmentId },
    usage: (month?: string) => alice.client.call(Ops.usageGet, month ? { month } : {}),
    stateOf: async (threadId: string) => (await alice.client.call(Ops.threadsGet, { id: threadId })).sandbox!.state,
    async launch() {
      const threadId = crypto.randomUUID();
      const { exit } = await rpc.call("orchestration.launchThread", launchPayload(environmentId, threadId), 1, 120_000);
      return { threadId, started: exit?._tag === "Success", refusal: JSON.stringify(exit?.cause ?? null) };
    },
    async used(provider: string, from: string, to: string, extra: { thread?: string; open?: boolean } = {}) {
      await sql()`insert into sandbox_usage (id, organization_id, user_id, sandbox_id, environment_id, thread_id, kind, sandbox_provider, cpus, memory_gb, disk_gb, started_at, last_seen_at, ended_at)
        values (${crypto.randomUUID()}, ${organizationId}, ${alice.userId}, ${crypto.randomUUID()}, ${environmentId}, ${extra.thread ?? null}, 'thread', ${provider}, 4, 8, 10,
          ${from}::timestamptz, ${to}::timestamptz, ${extra.open ? null : to}::timestamptz)`;
    },
    async reset() {
      await setLimits({ maxRunning: null, monthlyBudgetUsd: null, monthlyHours: null, rates: [] });
      for (const { id } of await alice.client.call(Ops.threadsList, {})) await alice.client.call(Ops.threadsDelete, { id });
      for (const key of [...fleet["warm"].keys()]) await fleet["discardWarm"](key);
      await until(async () => fleet["builds"].size, (size) => size === 0);
      await sql()`delete from sandbox_usage`;
    },
    async close() {
      rpc.close();
      await harness.close();
    },
  };
}
