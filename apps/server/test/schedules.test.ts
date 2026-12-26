import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { eq } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import * as Ops from "@t3cloud/contract";
import type { Fleet, ThreadShellUpdate } from "../src/core/fleet.ts";
import { missed, nextRun, sameSchedule, slotInZone, type Schedule } from "../src/core/schedule-times.ts";
import { ScheduledTasks } from "../src/core/schedules.ts";
import type { Owner } from "../src/core/services.ts";
import { purpose } from "../src/vault/vault.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { decodes } from "./t3.ts";

const at = (text: string) => new Date(text);
const NEW_YORK = "America/New_York";
const daily: Schedule = { type: "fixed_time", timeOfDay: "09:00" };
const HOUR = 3_600_000;

describe("when a schedule runs next", () => {
  test("a time of day is wall time in the server's zone, across a clock change", () => {
    expect(nextRun(daily, at("2026-03-07T15:00:00Z"), NEW_YORK)).toEqual(at("2026-03-08T13:00:00Z"));
    expect(nextRun(daily, at("2026-03-06T15:00:00Z"), NEW_YORK)).toEqual(at("2026-03-07T14:00:00Z"));
    expect(nextRun(daily, at("2026-03-07T08:59:59Z"), "UTC")).toEqual(at("2026-03-07T09:00:00Z"));
    expect(nextRun(daily, at("2026-03-07T09:00:00Z"), "UTC")).toEqual(at("2026-03-08T09:00:00Z"));
  });

  test("the hour that repeats when clocks go back runs once", () => {
    const early: Schedule = { type: "fixed_time", timeOfDay: "01:30" };
    const first = nextRun(early, at("2026-11-01T04:00:00Z"), NEW_YORK)!;
    expect(nextRun(early, first, NEW_YORK)!.getTime() - first.getTime()).toBeGreaterThan(23 * HOUR);
  });

  test("weekdays count from Sunday", () => {
    const monday: Schedule = { type: "fixed_time", timeOfDay: "9:00", weekdays: [1] };
    expect(nextRun(monday, at("2026-12-26T12:00:00Z"), "UTC")).toEqual(at("2026-12-28T09:00:00Z"));
    expect(nextRun(monday, at("2026-12-28T09:00:00Z"), "UTC")).toEqual(at("2027-01-04T09:00:00Z"));
  });

  test("an interval keeps its pace and skips what has passed", () => {
    const hourly: Schedule = { type: "interval", everyMs: HOUR };
    expect(nextRun(hourly, at("2026-12-26T10:00:05Z"), "UTC", at("2026-12-26T10:00:00Z"))).toEqual(at("2026-12-26T11:00:00Z"));
    expect(nextRun(hourly, at("2026-12-26T15:20:00Z"), "UTC", at("2026-12-26T10:00:00Z"))).toEqual(at("2026-12-26T16:00:00Z"));
    expect(nextRun({ type: "interval", everyMs: 1 }, at("2026-12-26T10:00:00Z"), "UTC")).toEqual(at("2026-12-26T10:01:00Z"));
  });

  test("a date runs once", () => {
    const once: Schedule = { type: "once", runAt: "2026-12-26T10:00:00Z" };
    expect(nextRun(once, at("2026-12-26T09:00:00Z"), "UTC")).toEqual(at("2026-12-26T10:00:00Z"));
    expect(nextRun(once, at("2026-12-26T10:00:00Z"), "UTC")).toBeNull();
  });

  test("only a time of day can be missed, after ten minutes", () => {
    expect(missed(daily, at("2026-12-26T09:00:00Z"), at("2026-12-26T09:10:00Z"), "UTC")).toBe(false);
    expect(missed(daily, at("2026-12-26T09:00:00Z"), at("2026-12-26T09:10:01Z"), "UTC")).toBe(true);
    expect(missed(daily, at("2026-12-25T09:00:00Z"), at("2026-12-26T09:05:00Z"), "UTC")).toBe(false);
    expect(missed({ type: "interval", everyMs: HOUR }, at("2026-12-20T09:00:00Z"), at("2026-12-26T09:05:00Z"), "UTC")).toBe(false);
  });

  test("a server that moves to another zone keeps the wall time", () => {
    expect(slotInZone(daily, at("2026-12-27T09:00:00Z"), at("2026-12-26T12:00:00Z"), NEW_YORK)).toEqual(at("2026-12-27T14:00:00Z"));
    expect(slotInZone(daily, at("2026-12-27T09:00:00Z"), at("2026-12-26T12:00:00Z"), "UTC")).toEqual(at("2026-12-27T09:00:00Z"));
  });

  test("the same schedule written differently is the same", () => {
    expect(sameSchedule({ type: "fixed_time", timeOfDay: "9:00", weekdays: [] }, { type: "fixed_time", timeOfDay: "09:00", weekdays: [6, 5, 4, 3, 2, 1, 0] })).toBe(true);
    expect(sameSchedule(daily, { type: "fixed_time", timeOfDay: "09:00", weekdays: [1] })).toBe(false);
  });
});

let harness: Harness;
let alice: Member;
let owner: Owner;
let project: string;

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open" });
  harness.t3cloud.gateway.schedules.stop();
  alice = await harness.signUp("alice@example.com");
  const organizationId = (await alice.client.call(Ops.accountGet, {})).organization.id;
  owner = { organizationId, userId: alice.userId };
  project = (await alice.client.call(Ops.environmentsGet, { id: "default" })).id;
}, 60_000);

afterAll(() => harness?.close(), 60_000);

beforeEach(async () => {
  await harness.t3cloud.services.db.delete(schema.scheduledTask);
  await harness.t3cloud.services.db.delete(schema.thread);
});

interface Stored {
  runs: { id: string; userMessageId: string; status: string; ordinal: number }[];
  messages: { id: string; runId: string | null }[];
}

function world(now: string) {
  const { services } = harness.t3cloud;
  const threads = new Map<string, Stored>();
  const receipts = new Set<string>();
  const sent: Record<string, any>[] = [];
  const launched: Record<string, any>[] = [];
  const awake = new Set<string>();
  const hears: ((update: ThreadShellUpdate) => void)[] = [];
  const gone: ((threadId: string) => void)[] = [];
  const door = {
    status: "running",
    fail: null as string | null,
    hold: Promise.resolve() as Promise<unknown>,
    async launch(_: Owner, payload: Record<string, unknown>) {
      await door.hold;
      if (door.fail) throw new Error(door.fail);
      const id = String(payload.threadId);
      await services.db.insert(schema.thread).values({ id, organizationId: owner.organizationId, ownerUserId: owner.userId, environmentId: project, projectId: project });
      threads.set(id, { runs: [], messages: [] });
      launched.push(payload);
    },
    async dispatch(_: Owner, command: Record<string, unknown>) {
      if (door.fail) throw new Error(door.fail);
      if (receipts.has(String(command.commandId))) return;
      receipts.add(String(command.commandId));
      const thread = threads.get(String(command.threadId)) ?? { runs: [], messages: [] };
      threads.set(String(command.threadId), thread);
      const run = { id: crypto.randomUUID(), userMessageId: String(command.messageId), status: door.status, ordinal: thread.runs.length + 1 };
      thread.runs.push(run);
      thread.messages.push({ id: String(command.messageId), runId: run.id });
      awake.add(String(command.threadId));
      sent.push(command);
    },
    refusal: async () => null as string | null,
  };
  const fleet = {
    onThreadShell: (hear: (update: ThreadShellUpdate) => void) => hears.push(hear),
    onThreadGone: (hear: (threadId: string) => void) => gone.push(hear),
    isAwake: (id: string) => awake.has(id),
    clientFor: async (id: string) => ({ "orchestration.getThreadProjection": () => Effect.succeed(threads.get(id)) }),
    deleteThread: async (id: string) => void (await services.db.delete(schema.thread).where(eq(schema.thread.id, id))),
  } as unknown as Fleet;
  const clock = { now: at(now), zone: "UTC" };
  const server = () => {
    const made = new ScheduledTasks(services, fleet, door);
    made.clock.now = () => clock.now;
    made.clock.timeZone = () => clock.zone;
    return made;
  };
  const schedules = server();
  const call = (method: string, payload: Record<string, unknown>, by = schedules) =>
    Effect.runPromise(by.answer(owner, `scheduledTasks.${method}`, payload) as Effect.Effect<any, unknown>);
  const list = async () => (await schedules.list(owner)).tasks;
  const tick = async (by = schedules) => {
    await by.tick();
    await by.settled();
  };
  const ends = async (threadId: string, status: string) => {
    threads.get(threadId)!.runs.at(-1)!.status = status;
    for (const hear of hears) hear({ ...owner, threadId, shell: { latestRunId: crypto.randomUUID(), status } });
  };
  return { schedules, server, door, clock, sent, launched, threads, awake, gone, call, list, tick, ends };
}

const input = (fields: Record<string, unknown> = {}) => ({
  title: "Morning check",
  prompt: "Look at the open issues, alice's private words",
  enabled: true,
  schedule: { type: "interval", everyMs: HOUR },
  projectId: project,
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  ...fields,
});

describe("saving a schedule", () => {
  test("it is stored sealed, answered as T3 expects, and sent to every window", async () => {
    const { schedules, call } = world("2026-12-26T10:00:00Z");
    const seen: any[] = [];
    const reading = Effect.runPromise(Stream.runForEach(Stream.take(schedules.answer(owner, "scheduledTasks.subscribe", {}) as Stream.Stream<any>, 2), (item) => Effect.sync(() => void seen.push(item))));
    await until(async () => seen.length, (length) => length === 1);
    const { task } = await call("upsert", input());
    await reading;
    decodes("scheduledTasks.upsert", { task });
    decodes("scheduledTasks.subscribe", seen[1]);
    expect(seen[1]).toEqual({ tasks: [task], timeZone: "UTC" });
    expect(task).toMatchObject({ threadMode: "new_thread", sendMode: "queue", nextRunAt: "2026-12-26T11:00:00.000Z", lastRunStatus: "never", createdBy: "user" });
    const [row] = await harness.t3cloud.services.db.select().from(schema.scheduledTask);
    expect(JSON.stringify(row)).not.toContain("private words");
    expect(JSON.stringify(row)).not.toContain("Morning check");
  });

  test("a repeated create is one schedule, and a new title does not move the next run", async () => {
    const { call, clock, list } = world("2026-12-26T10:00:00Z");
    const { task } = await call("upsert", input({ commandId: "one" }));
    clock.now = at("2026-12-26T10:30:00Z");
    await call("upsert", input({ commandId: "one", title: "Renamed" }));
    expect(await list()).toMatchObject([{ id: task.id, title: "Renamed", nextRunAt: "2026-12-26T11:00:00.000Z" }]);
    await call("upsert", input({ id: task.id, schedule: { type: "interval", everyMs: 2 * HOUR } }));
    expect((await list())[0]!.nextRunAt).toBe("2026-12-26T12:30:00.000Z");
  });

  test("what t3cloud cannot run is refused", async () => {
    const { call, door, list } = world("2026-12-26T10:00:00Z");
    const refused = (fields: Record<string, unknown>, message: RegExp) => expect(call("upsert", input(fields))).rejects.toThrow(message);
    await refused({ schedule: { type: "webhook" } }, /webhook/);
    await refused({ gateScript: "true" }, /command before/);
    await refused({ projectId: crypto.randomUUID() }, /Choose a project in one of your t3cloud environments/);
    await refused({ threadId: crypto.randomUUID() }, /not found/);
    await refused({ id: "gone", requireExisting: true }, /not found/);
    await refused({ schedule: { type: "once", runAt: "2026-12-26T09:00:00Z" } }, /has passed/);
    door.refusal = async () => "this environment does not offer codex";
    await refused({}, /does not offer/);
    expect(await list()).toEqual([]);
  });

  test("off means no next run, and on starts the clock again", async () => {
    const { call, clock, tick, sent } = world("2026-12-26T10:00:00Z");
    const { task } = await call("upsert", input());
    expect((await call("setEnabled", { id: task.id, enabled: false })).task.nextRunAt).toBeNull();
    clock.now = at("2026-12-26T12:00:00Z");
    await tick();
    expect(sent).toHaveLength(0);
    expect((await call("setEnabled", { id: task.id, enabled: true })).task.nextRunAt).toBe("2026-12-26T13:00:00.000Z");
    expect(await call("delete", { id: task.id })).toEqual({ id: task.id });
    await expect(call("setEnabled", { id: task.id, enabled: true })).rejects.toThrow(/not found/);
  });
});

describe("running a schedule", () => {
  test("a new thread each time, once per occurrence, even with two servers", async () => {
    const { schedules, server, call, clock, launched, sent, list } = world("2026-12-26T10:00:00Z");
    const { task } = await call("upsert", input());
    clock.now = at("2026-12-26T11:00:01Z");
    const other = server();
    await Promise.all([schedules.tick(), other.tick(), schedules.tick()]);
    await Promise.all([schedules.settled(), other.settled()]);
    expect(launched).toHaveLength(1);
    expect(launched[0]).toMatchObject({ title: "Morning check", projectId: project, modelSelection: { instanceId: "codex" } });
    expect(sent).toMatchObject([{ type: "message.dispatch", scheduledTaskId: task.id, text: input().prompt, threadId: launched[0]!.threadId }]);
    expect(await list()).toMatchObject([{ lastRunStatus: "succeeded", lastRunInProgress: true, runCount: 1, nextRunAt: "2026-12-26T12:00:00.000Z", threadId: null }]);
    clock.now = at("2026-12-26T12:00:00Z");
    await schedules.tick();
    await schedules.settled();
    expect(new Set(launched.map(({ threadId }) => threadId)).size).toBe(2);
  });

  test("a server that was off runs an interval once and skips a time of day", async () => {
    const { call, clock, tick, sent, list } = world("2026-12-26T08:00:00Z");
    await call("upsert", input({ id: "interval" }));
    await call("upsert", input({ id: "daily", schedule: daily }));
    clock.now = at("2026-12-29T15:30:00Z");
    await tick();
    await tick();
    expect(sent.map(({ scheduledTaskId }) => scheduledTaskId)).toEqual(["interval"]);
    const byId = Object.fromEntries((await list()).map((task) => [task.id, task]));
    expect(byId.interval).toMatchObject({ runCount: 1, nextRunAt: "2026-12-29T16:00:00.000Z" });
    expect(byId.daily).toMatchObject({ runCount: 0, lastRunStatus: "failed", lastRunError: expect.stringContaining("Missed"), nextRunAt: "2026-12-30T09:00:00.000Z" });
  });

  test("the first run binds its thread, later ones send to it, and a fresh session drops the context", async () => {
    const { call, clock, tick, sent, launched, list, ends } = world("2026-12-26T10:00:00Z");
    await call("upsert", input({ threadMode: "fresh_session" }));
    clock.now = at("2026-12-26T11:00:00Z");
    await tick();
    const { threadId } = launched[0]!;
    expect((await list())[0]!.threadId).toBe(threadId);
    await ends(threadId, "completed");
    await until(list, ([task]) => !task!.lastRunInProgress);
    clock.now = at("2026-12-26T12:00:00Z");
    await tick();
    expect(launched).toHaveLength(1);
    expect(sent[0]!.freshContext).toBeUndefined();
    expect(sent[1]).toMatchObject({ threadId, freshContext: true, dispatchMode: { type: "queue_after_active" }, explicitQueue: true });
  });

  test("a busy thread holds one waiting message, not one per occurrence", async () => {
    const { call, clock, tick, sent, door, list, ends, launched } = world("2026-12-26T10:00:00Z");
    await call("upsert", input({ threadMode: "continue" }));
    door.status = "queued";
    for (const hour of [11, 12, 13]) {
      clock.now = at(`2026-12-26T${hour}:00:00Z`);
      await tick();
    }
    expect(sent).toHaveLength(1);
    expect((await list())[0]).toMatchObject({ lastRunQueued: true, nextRunAt: "2026-12-26T14:00:00.000Z" });
    await ends(launched[0]!.threadId, "running");
    await until(list, ([task]) => !task!.lastRunQueued);
    clock.now = at("2026-12-26T14:00:00Z");
    await tick();
    expect(sent).toHaveLength(2);
  });

  test("send mode auto joins the turn that is running", async () => {
    const { call, clock, tick, sent, threads } = world("2026-12-26T10:00:00Z");
    await call("upsert", input({ threadMode: "continue", sendMode: "auto" }));
    clock.now = at("2026-12-26T11:00:00Z");
    await tick();
    expect(sent[0]).toMatchObject({ deliveryIntent: "auto", dispatchMode: { type: "start_immediately" } });
    clock.now = at("2026-12-26T12:00:00Z");
    await tick();
    expect(sent[1]!.dispatchMode).toEqual({ type: "steer_active", targetRunId: threads.get(sent[0]!.threadId)!.runs[0]!.id });
  });

  test("how the agent's turn ends is recorded, and a date that worked is removed", async () => {
    const { call, clock, tick, launched, list, ends } = world("2026-12-26T10:00:00Z");
    await call("upsert", input({ id: "fails" }));
    clock.now = at("2026-12-26T11:00:00Z");
    await tick();
    await ends(launched[0]!.threadId, "failed");
    expect(await until(list, ([task]) => task!.lastRunStatus === "failed")).toMatchObject([{ lastRunError: "The agent run failed." }]);
    await call("delete", { id: "fails" });
    await call("upsert", input({ id: "date", schedule: { type: "once", runAt: "2026-12-26T14:00:00+02:00" } }));
    clock.now = at("2026-12-26T12:30:00Z");
    await tick();
    expect(await list()).toMatchObject([{ id: "date", nextRunAt: null, lastRunInProgress: true }]);
    await tick();
    expect(launched).toHaveLength(2);
    await ends(launched[1]!.threadId, "completed");
    await until(list, (tasks) => tasks.length === 0);
  });

  test("a run that cannot start is recorded with its reason and tried again at the next occurrence", async () => {
    const { call, clock, tick, door, list, sent } = world("2026-12-26T10:00:00Z");
    await call("upsert", input());
    door.fail = "t3cloud: This environment has no ready build yet.";
    clock.now = at("2026-12-26T11:00:00Z");
    await tick();
    expect(await list()).toMatchObject([{ lastRunStatus: "failed", lastRunError: door.fail, runCount: 1 }]);
    door.fail = null;
    await tick();
    expect(sent).toHaveLength(0);
    clock.now = at("2026-12-26T12:00:00Z");
    await tick();
    expect(sent).toHaveLength(1);
  });

  test("a run that never starts is given up, and nothing is sent when its thread comes late", async () => {
    const { schedules, call, clock, tick, door, list, launched, sent } = world("2026-12-26T10:00:00Z");
    schedules.timing.startWithinMs = 50;
    await call("upsert", input());
    const slow = Promise.withResolvers<void>();
    door.hold = slow.promise;
    clock.now = at("2026-12-26T11:00:00Z");
    await tick();
    expect(await list()).toMatchObject([{ lastRunStatus: "failed", lastRunError: expect.stringContaining("took too long to start"), runCount: 1 }]);
    slow.resolve();
    await until(async () => launched.length, (count) => count === 1);
    const late = String(launched[0]!.threadId);
    await until(() => harness.t3cloud.services.db.select().from(schema.thread).where(eq(schema.thread.id, late)), (rows) => rows.length === 0);
    expect(sent).toHaveLength(0);
    schedules.timing.startWithinMs = 60_000;
    clock.now = at("2026-12-26T12:00:00Z");
    await tick();
    expect(sent).toHaveLength(1);
  });

  test("one person's stuck runs leave room for everyone else's", async () => {
    const { schedules, call, clock, door, launched, sent } = world("2026-12-26T10:00:00Z");
    const { db } = harness.t3cloud.services;
    for (let task = 0; task < 6; task++) await call("upsert", input({ title: `stuck ${task}` }));
    const slow = Promise.withResolvers<void>();
    door.hold = slow.promise;
    clock.now = at("2026-12-26T11:00:00Z");
    await schedules.tick();
    await schedules.tick();
    const running = () => db.select().from(schema.scheduledTask).where(eq(schema.scheduledTask.lastRunStatus, "running"));
    expect(await running()).toHaveLength(4);
    const [row] = await db.select().from(schema.scheduledTask).where(eq(schema.scheduledTask.lastRunStatus, "never")).limit(1);
    const bob = await harness.signUp("bob@example.com");
    const { id: organizationId } = (await bob.client.call(Ops.accountGet, {})).organization;
    const cipher = await harness.t3cloud.services.keys.cipher(organizationId);
    const theirs = { organizationId, userId: bob.userId, id: "bobs" };
    await db.insert(schema.scheduledTask).values({ ...row!, ...theirs, content: cipher.seal(JSON.stringify({ title: "bob's", prompt: "hi" }), purpose.scheduledTask(theirs, "bobs")) });
    await schedules.tick();
    expect((await running()).filter(({ userId }) => userId === bob.userId)).toHaveLength(1);
    expect(await running()).toHaveLength(5);
    slow.resolve();
    await schedules.settled();
    expect(launched).toHaveLength(5);
    await schedules.tick();
    await schedules.settled();
    expect(sent).toHaveLength(7);
  });

  test("run now works while it is off, and not twice at once", async () => {
    const { call, door, sent } = world("2026-12-26T10:00:00Z");
    const { task } = await call("upsert", input({ enabled: false }));
    let release = () => {};
    door.hold = new Promise<void>((resolve) => (release = resolve));
    const first = call("runNow", { id: task.id });
    await until(() => harness.t3cloud.services.db.select().from(schema.scheduledTask), ([row]) => row!.lastRunStatus === "running");
    await expect(call("runNow", { id: task.id })).rejects.toThrow(/already running/);
    release();
    decodes("scheduledTasks.runNow", await first);
    expect((await first).task).toMatchObject({ lastRunStatus: "succeeded", nextRunAt: null, enabled: false });
    expect(sent).toHaveLength(1);
  });

  test("someone who left the organization runs nothing more", async () => {
    const { call, clock, tick, sent, list } = world("2026-12-26T10:00:00Z");
    await call("upsert", input());
    const { db } = harness.t3cloud.services;
    const [membership] = await db.delete(schema.member).where(eq(schema.member.userId, owner.userId)).returning();
    clock.now = at("2026-12-26T11:00:00Z");
    await tick();
    await db.insert(schema.member).values(membership!);
    expect(sent).toHaveLength(0);
    expect(await list()).toMatchObject([{ enabled: false, nextRunAt: null, lastRunStatus: "failed", lastRunError: expect.stringContaining("no longer a member") }]);
  });

  test("deleting the thread deletes the schedule that sends to it", async () => {
    const { call, clock, tick, launched, gone, list } = world("2026-12-26T10:00:00Z");
    await call("upsert", input({ threadMode: "continue" }));
    clock.now = at("2026-12-26T11:00:00Z");
    await tick();
    for (const hear of gone) hear(launched[0]!.threadId);
    await until(list, (tasks) => tasks.length === 0);
  });
});

describe("a server that restarts in the middle of a run", () => {
  const leaveRunning = async (run: object, fields: Record<string, unknown> = {}) => {
    await harness.t3cloud.services.db.update(schema.scheduledTask).set({ lastRunStatus: "running", lastRunAt: at("2026-12-26T11:00:00Z"), nextRunAt: at("2026-12-26T12:00:00Z"), run: run as never, ...fields });
  };
  const run = { commandId: "scheduled-task:x", messageId: "message", threadId: "half-started", trigger: "scheduled", dueAt: "2026-12-26T11:00:00.000Z" };

  test("a run that never reached its thread starts again in a clean one", async () => {
    const { server, call, clock, launched, sent, list } = world("2026-12-26T10:00:00Z");
    await call("upsert", input());
    await leaveRunning({ ...run, launched: false });
    await harness.t3cloud.services.db.insert(schema.thread).values({ id: "half-started", organizationId: owner.organizationId, ownerUserId: owner.userId, environmentId: project, projectId: project });
    clock.now = at("2026-12-26T11:01:00Z");
    const next = server();
    await next.start();
    await next.settled();
    next.stop();
    expect(launched).toHaveLength(1);
    expect(launched[0]!.threadId).not.toBe("half-started");
    expect(sent).toHaveLength(1);
    expect(await list()).toMatchObject([{ lastRunStatus: "succeeded", runCount: 1 }]);
    expect((await harness.t3cloud.services.db.select().from(schema.thread)).map(({ id }) => id)).toEqual([launched[0]!.threadId]);
  });

  test("a message already sent is not sent twice", async () => {
    const { server, call, clock, door, sent, launched, list } = world("2026-12-26T10:00:00Z");
    await call("upsert", input());
    await door.launch(owner, { threadId: "half-started" });
    await door.dispatch(owner, { ...run });
    await leaveRunning({ ...run, launched: true });
    clock.now = at("2026-12-26T11:01:00Z");
    const next = server();
    await next.start();
    await next.settled();
    next.stop();
    expect(launched).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(await list()).toMatchObject([{ lastRunStatus: "succeeded", lastRunInProgress: true }]);
  });

  test("a time of day that is long past is not run late", async () => {
    const { server, call, clock, launched, list } = world("2026-12-26T10:00:00Z");
    await call("upsert", input({ schedule: { type: "fixed_time", timeOfDay: "11:00" } }));
    await leaveRunning({ ...run, launched: false }, { nextRunAt: at("2026-12-27T11:00:00Z") });
    clock.now = at("2026-12-26T18:00:00Z");
    const next = server();
    await next.start();
    await next.settled();
    next.stop();
    expect(launched).toHaveLength(0);
    expect(await list()).toMatchObject([{ lastRunStatus: "failed", lastRunError: expect.stringContaining("interrupted") }]);
  });

  test("the end of a run is still heard", async () => {
    const first = world("2026-12-26T10:00:00Z");
    await first.call("upsert", input());
    first.clock.now = at("2026-12-26T11:00:00Z");
    await first.tick();
    first.schedules.stop();
    const next = first.server();
    await next.load();
    await first.ends(first.launched[0]!.threadId, "completed");
    await until(first.list, ([task]) => !task!.lastRunInProgress);
  });
});
