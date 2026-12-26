import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { startUsage } from "./fixtures/usage.ts";
import { until } from "./harness.ts";

let started: Awaited<ReturnType<typeof startUsage>>;

beforeAll(async () => {
  started = await startUsage();
}, 240_000);

beforeEach(() => started.reset(), 120_000);

afterAll(() => started?.close(), 60_000);

function holdAgainstLateEvents(target: object, values: Record<string, unknown>) {
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(target, name, { configurable: true, enumerable: true, get: () => value, set: () => undefined });
}

async function idle(threadId: string, minutes: number) {
  const { fleet } = started;
  const awake = fleet["awake"].get(threadId)!;
  await until(async () => awake.activeRun || fleet["transitions"].busy(threadId), (busy) => !busy);
  holdAgainstLateEvents(awake, { activeRun: false, lastActivity: Date.now() - minutes * 60_000 });
}

const refusal = (work: Promise<unknown>) => work.then(() => null, (error: Ops.T3CloudError) => ({ code: error.code, message: error.message }));

test("without limits set, nothing is limited", async () => {
  const { alice, usage, launch } = started;
  expect(await alice.client.call(Ops.usageLimits, {})).toEqual({ maxRunning: null, monthlyBudgetUsd: null, monthlyHours: null, rates: [] });
  expect((await Promise.all([launch(), launch(), launch()])).map(({ started }) => started)).toEqual([true, true, true]);
  expect((await usage()).running).toBe(3);
}, 240_000);

test("a limit left out of a change keeps its value, and null removes it", async () => {
  const { setLimits } = started;
  await setLimits({ maxRunning: 3, monthlyBudgetUsd: 12.5 });
  expect(await setLimits({ monthlyHours: 40 })).toEqual({ maxRunning: 3, monthlyBudgetUsd: 12.5, monthlyHours: 40, rates: [] });
  expect(await setLimits({ maxRunning: null })).toMatchObject({ maxRunning: null, monthlyBudgetUsd: 12.5 });
  await expect(setLimits({ maxRunning: 0 })).rejects.toThrow();
});

test("threads launched together never pass the running limit", async () => {
  const { alice, sql, setLimits, launch } = started;
  await setLimits({ maxRunning: 2 });
  const launched = await Promise.all([launch(), launch(), launch(), launch(), launch()]);
  expect(launched.filter(({ started }) => started)).toHaveLength(2);
  for (const { started, refusal } of launched) if (!started) expect(refusal).toContain("You’ve reached the limit of 2 running sandboxes");
  expect(await sql()`select id from sandbox where state in ('starting', 'awake')`).toHaveLength(2);
  expect(await alice.client.call(Ops.threadsList, {})).toHaveLength(2);
}, 240_000);

test("threads woken together never pass the running limit, and the refused one stays asleep", async () => {
  const { alice, setLimits, usage, stateOf, launch } = started;
  const [one, two] = await Promise.all([launch(), launch()]);
  for (const { threadId } of [one, two]) await alice.client.call(Ops.threadsSleep, { id: threadId });
  await setLimits({ maxRunning: 1 });
  const woken = await Promise.all([one, two].map(({ threadId }) => refusal(alice.client.call(Ops.threadsWake, { id: threadId }))));
  expect(woken.filter((result) => result === null)).toHaveLength(1);
  expect(woken.find((result) => result !== null)).toMatchObject({ code: "limit_reached", message: expect.stringContaining("usage set-limits") });
  expect((await Promise.all([one, two].map(({ threadId }) => stateOf(threadId)))).sort()).toEqual(["asleep", "awake"]);
}, 240_000);

test("a thread whose sandbox its provider paused doesn't count against its own wake", async () => {
  const { alice, sql, setLimits, stateOf, launch } = started;
  const [paused, other] = [await launch(), await launch()];
  for (const { threadId } of [paused, other]) await alice.client.call(Ops.threadsSleep, { id: threadId });
  await sql()`update sandbox set state = 'awake' where thread_id = ${paused.threadId}`;
  await setLimits({ maxRunning: 1 });
  expect(await refusal(alice.client.call(Ops.threadsWake, { id: other.threadId }))).toMatchObject({ code: "limit_reached" });
  expect(await refusal(alice.client.call(Ops.threadsWake, { id: paused.threadId }))).toBeNull();
  expect([await stateOf(paused.threadId), await stateOf(other.threadId)]).toEqual(["awake", "asleep"]);
}, 240_000);

test("at the running limit the thread that has been idle the longest goes to sleep for the new one", async () => {
  const { setLimits, stateOf, launch } = started;
  const [recent, oldest] = [await launch(), await launch()];
  await idle(recent.threadId, 2);
  await idle(oldest.threadId, 3);
  await setLimits({ maxRunning: 2 });
  expect((await launch()).started).toBe(true);
  expect([await stateOf(recent.threadId), await stateOf(oldest.threadId)]).toEqual(["awake", "asleep"]);
}, 240_000);

test("a thread whose agent works, or that was just used, is never stopped to make room", async () => {
  const { alice, fleet, environmentId, setLimits, stateOf, launch } = started;
  const { threadId } = await launch();
  await setLimits({ maxRunning: 1 });
  await idle(threadId, 0);
  expect((await launch()).started).toBe(false);
  await idle(threadId, 2);
  for (const busy of ["activeRun", "backgroundWork"]) {
    holdAgainstLateEvents(fleet["awake"].get(threadId)!, { [busy]: true });
    expect((await launch()).started).toBe(false);
    expect(await refusal(alice.client.call(Ops.buildsStart, { environmentId }))).toMatchObject({ code: "limit_reached" });
    holdAgainstLateEvents(fleet["awake"].get(threadId)!, { [busy]: false });
  }
  expect(await stateOf(threadId)).toBe("awake");
}, 240_000);

test("too few idle threads to get below a lowered limit means none is put to sleep in vain", async () => {
  const { setLimits, stateOf, launch } = started;
  const [working, resting] = [await launch(), await launch()];
  await idle(working.threadId, 0);
  await idle(resting.threadId, 2);
  await setLimits({ maxRunning: 1 });
  expect((await launch()).started).toBe(false);
  expect(await stateOf(resting.threadId)).toBe("awake");
}, 240_000);

test("a sandbox prepared ahead never pushes a thread out, and is the first to go", async () => {
  const { alice, fleet, sql, owner, setLimits, stateOf, launch } = started;
  const other = (await alice.client.call(Ops.environmentsGet, { id: "default" })).id;
  const { threadId } = await launch();
  await idle(threadId, 2);
  await setLimits({ maxRunning: 1 });
  await fleet.prewarm(owner);
  await until(async () => fleet["warm"].size, (size) => size === 0);
  expect(await stateOf(threadId)).toBe("awake");
  await setLimits({ maxRunning: 2 });
  await fleet.prewarm({ ...owner, environmentId: other });
  const prepared = (await [...fleet["warm"].values()][0]!.ready)!;
  expect((await launch()).started).toBe(true);
  expect(await stateOf(threadId)).toBe("awake");
  expect((await sql()`select state from sandbox where id = ${prepared.row.id}`)[0].state).toBe("gone");
}, 240_000);

test("a build counts as a running sandbox until it ends", async () => {
  const { alice, fleet, environmentId, setLimits, launch } = started;
  await setLimits({ maxRunning: 1 });
  const build = await alice.client.call(Ops.buildsStart, { environmentId });
  expect(await refusal(alice.client.call(Ops.buildsStart, { environmentId: "default" }))).toMatchObject({ code: "limit_reached" });
  await fleet.waitForBuild(build.id);
  expect((await alice.client.call(Ops.buildsGet, { id: build.id })).status).toBe("ready");
  expect((await launch()).started).toBe(true);
}, 240_000);

test("used up hours refuse a launch, a wake, a build and a sandbox prepared ahead, and leave a running thread alone", async () => {
  const { alice, fleet, sql, environmentId, owner, setLimits, stateOf, launch, used } = started;
  const [running, asleep] = [await launch(), await launch()];
  await alice.client.call(Ops.threadsSleep, { id: asleep.threadId });
  await sql()`update sandbox_usage set started_at = date_trunc('month', now(), 'UTC'), last_seen_at = date_trunc('month', now(), 'UTC') + interval '1 minute', ended_at = null
    where thread_id = ${running.threadId}`;
  await setLimits({ monthlyHours: 0.01 });
  expect((await launch()).refusal).toContain("You’ve reached your monthly limit of 0.01 sandbox hours");
  expect(await refusal(alice.client.call(Ops.threadsWake, { id: asleep.threadId }))).toMatchObject({ code: "limit_reached" });
  expect(await refusal(alice.client.call(Ops.buildsStart, { environmentId }))).toMatchObject({ code: "limit_reached" });
  await fleet.prewarm(owner);
  await until(async () => fleet["warm"].size, (size) => size === 0);
  expect([await stateOf(running.threadId), await stateOf(asleep.threadId)]).toEqual(["awake", "asleep"]);
}, 240_000);

test("an environment saved at a limit is kept, and its build says why it did not run", async () => {
  const { alice, environmentId, setLimits, used } = started;
  await setLimits({ monthlyHours: 0 });
  const saved = await alice.client.call(Ops.environmentsUpdate, { id: environmentId, setupScript: "true" });
  expect(saved).toMatchObject({ setupScript: "true", build: { status: "failed", error: expect.stringContaining("monthly limit of 0 sandbox hours") } });
  expect(saved.readyBuild).not.toBeNull();
}, 60_000);

test("a used up budget refuses a launch, and a provider with no known price does not use it up", async () => {
  const { setLimits, launch, used } = started;
  const month = new Date().toISOString().slice(0, 7);
  const [from, to] = [`${month}-01T00:00:00Z`, `${month}-01T10:00:00Z`];
  await setLimits({ monthlyBudgetUsd: 3 });
  await used("vercel", from, to);
  expect((await launch()).started).toBe(true);
  await used("e2b", from, to);
  expect((await launch()).refusal).toContain("Estimated sandbox costs have reached your monthly budget of $3.");
}, 240_000);
