import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { Fleet } from "../src/core/fleet.ts";
import { ShellHub } from "../src/core/shell.ts";
import { LOCAL_ACCOUNT } from "../src/sandbox/provider.ts";
import { startUsage } from "./fixtures/usage.ts";
import { until } from "./harness.ts";

let started: Awaited<ReturnType<typeof startUsage>>;

beforeAll(async () => {
  started = await startUsage();
}, 90_000);

beforeEach(() => started.reset(), 60_000);

afterAll(() => started?.close(), 60_000);

const intervals = async (threadId: string) => [...(await started.sql()`select * from sandbox_usage where thread_id = ${threadId} order by started_at`)];

test("a thread's time is recorded while it is awake and outlives the thread", async () => {
  const { alice, environmentId, usage, launch } = started;
  const { threadId } = await launch();
  expect(await intervals(threadId)).toMatchObject([{ kind: "thread", environment_id: environmentId, user_id: alice.userId, sandbox_provider: "local", ended_at: null }]);
  await alice.client.call(Ops.threadsSleep, { id: threadId });
  await alice.client.call(Ops.threadsWake, { id: threadId });
  const [first, second] = await intervals(threadId);
  expect(first.ended_at).not.toBeNull();
  expect(second.ended_at).toBeNull();
  expect(second.started_at.getTime()).toBeGreaterThanOrEqual(first.ended_at.getTime());
  await alice.client.call(Ops.threadsDelete, { id: threadId });
  expect((await intervals(threadId)).every(({ ended_at }: { ended_at: Date | null }) => ended_at !== null)).toBe(true);
  expect((await usage()).threads).toMatchObject([{ id: threadId, title: null, estimatedUsd: null }]);
}, 90_000);

test("builds and sandboxes prepared ahead are recorded, and a prepared one becomes its thread's", async () => {
  const { alice, fleet, sql, environmentId, owner, launch } = started;
  await fleet.waitForBuild((await alice.client.call(Ops.buildsStart, { environmentId })).id);
  await fleet.prewarm(owner);
  await [...fleet["warm"].values()][0]!.ready;
  const kinds = async () => (await sql()`select kind, thread_id from sandbox_usage order by started_at`).map((row: object) => ({ ...row }));
  expect(await kinds()).toEqual([{ kind: "build", thread_id: null }, { kind: "prepared", thread_id: null }]);
  const { threadId } = await launch();
  expect(await kinds()).toEqual([{ kind: "build", thread_id: null }, { kind: "thread", thread_id: threadId }]);
}, 90_000);

async function restartedAfterAnHour(threadId: string) {
  const { harness, fleet, sql } = started;
  await fleet["detach"](threadId);
  await sql()`update sandbox_usage set started_at = now() - interval '3 hours', last_seen_at = now() - interval '1 hour' where thread_id = ${threadId}`;
  const [{ last_seen_at: lastSeen }] = await intervals(threadId);
  const restarted = new Fleet(harness.t3cloud.services, new ShellHub());
  await restarted.boot();
  return { restarted, lastSeen: lastSeen as Date };
}

test("after a restart, a sandbox its provider paused meanwhile counts only until it was last seen running", async () => {
  const { harness, sql, stateOf, launch } = started;
  const { threadId } = await launch();
  const [{ provider_ref: ref }] = await sql()`select provider_ref from sandbox where thread_id = ${threadId}`;
  await harness.t3cloud.services.provider.pause(LOCAL_ACCOUNT, ref);
  const { restarted, lastSeen } = await restartedAfterAnHour(threadId);
  try {
    await until(() => stateOf(threadId), (state) => state === "asleep");
    expect((await intervals(threadId)).map(({ ended_at }: { ended_at: Date }) => ended_at)).toEqual([lastSeen]);
  } finally {
    await restarted.stop();
  }
}, 90_000);

test("after a restart, a sandbox still running counts through the time the server was down", async () => {
  const { launch } = started;
  const { threadId } = await launch();
  const { restarted, lastSeen } = await restartedAfterAnHour(threadId);
  try {
    await until(async () => restarted["awake"].has(threadId), Boolean);
    const [open, ...others] = await intervals(threadId);
    expect(others).toEqual([]);
    expect(open.ended_at).toBeNull();
    expect(open.last_seen_at.getTime()).toBeGreaterThan(lastSeen.getTime() + 50 * 60_000);
  } finally {
    await restarted.stop();
  }
}, 90_000);

test("a month adds up its own hours only, with an estimate where the price is known", async () => {
  const { environmentId, usage, used } = started;
  await used("e2b", "2026-10-31T20:00:00Z", "2026-11-01T10:00:00Z", { thread: "long" });
  await used("vercel", "2026-11-10T00:00:00Z", "2026-11-10T05:00:00Z", { open: true });
  const e2b = (4 * 0.0504 + 8 * 0.0162) * 10;
  const november = await usage("2026-11");
  expect(november).toMatchObject({ month: "2026-11", hours: 15, unpricedHours: 5 });
  expect(november.estimatedUsd).toBeCloseTo(e2b, 6);
  expect(november.environments).toMatchObject([{ id: environmentId, name: "app", hours: 15 }]);
  expect(november.providers).toMatchObject([{ id: "e2b", name: "E2B", hours: 10 }, { id: "vercel", hours: 5, estimatedUsd: null }]);
  expect(november.threads).toMatchObject([{ id: "long", title: null, hours: 10 }]);
  expect((await usage("2026-10")).hours).toBe(4);
  expect(await usage("2026-09")).toMatchObject({ hours: 0, estimatedUsd: 0, environments: [] });
});

test("an organization's own rate replaces the list price", async () => {
  const { setLimits, usage, used } = started;
  await used("e2b", "2026-11-01T00:00:00Z", "2026-11-01T10:00:00Z");
  await used("vercel", "2026-11-10T00:00:00Z", "2026-11-10T10:00:00Z");
  await setLimits({ rates: [{ provider: "vercel", vcpuHour: 0.1, memoryGbHour: 0, diskGbHour: 0.01 }, { provider: "e2b", vcpuHour: 0, memoryGbHour: 0.05, diskGbHour: 0 }] });
  const { estimatedUsd, unpricedHours } = await usage("2026-11");
  expect(unpricedHours).toBe(0);
  expect(estimatedUsd).toBeCloseTo((0.4 + 0.1) * 10 + 0.4 * 10, 6);
});

test("every list price names the provider's page and the day it was checked", () => {
  for (const id of Ops.SANDBOX_PROVIDER_IDS) {
    const { price } = Ops.SANDBOX_PROVIDERS[id];
    if (!price) continue;
    expect(price.source).toStartWith("https://");
    expect(price.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(price.vcpuHour).toBeGreaterThan(0);
  }
  expect(Ops.SANDBOX_PROVIDERS.docker.price).toBeNull();
});
