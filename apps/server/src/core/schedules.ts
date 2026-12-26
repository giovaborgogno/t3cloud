import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { and, asc, count, desc, eq, isNotNull, lte, ne, or, sql } from "drizzle-orm";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import {
  ScheduledTask,
  ScheduledTaskError,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts/scheduledTask";
import { errorText, T3CloudError } from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import type { ScheduledRun } from "@t3cloud/db/schema";
import { isMember } from "../auth/actor.ts";
import { purpose } from "../vault/vault.ts";
import type { Fleet } from "./fleet.ts";
import { resolveProject } from "./projects.ts";
import { missed, nextRun, sameSchedule, serverTimeZone, slotInZone, type Schedule } from "./schedule-times.ts";
import { ownerKey, type Owner, type Services } from "./services.ts";

export interface ThreadDoor {
  readonly launch: (owner: Owner, payload: Record<string, unknown>) => Promise<unknown>;
  readonly dispatch: (owner: Owner, command: Record<string, unknown>) => Promise<unknown>;
  readonly refusal: (environmentId: string, payload: unknown) => Promise<string | null>;
}

const tasks = schema.scheduledTask;
type Row = typeof tasks.$inferSelect;
type Key = Pick<Row, "organizationId" | "userId" | "id">;
type Task = typeof ScheduledTask.Encoded;
type Runs = OrchestrationV2ThreadProjection["runs"];

const TICK_MS = 10_000;
const MAX_STARTING = 16;
const MAX_STARTING_PER_PERSON = 4;
const PROJECTION_WITHIN = "30 seconds";
const MAX_TASKS_PER_PERSON = 100;
const MAX_ID_LENGTH = 200;
const MAX_PROMPT_LENGTH = 120_000;
const MAX_ERROR_LENGTH = 500;

const MISSED = "Missed this run by more than ten minutes. t3cloud will try again at the next scheduled time.";
const INTERRUPTED = "A server restart interrupted this run.";
const TOO_SLOW = "The run took too long to start. Check the thread for your message before trying again.";
const NOT_FOUND = "Scheduled task not found.";
const LEFT = "You are no longer a member of this organization.";
const UNSUCCESSFUL: Partial<Record<Runs[number]["status"], string>> = {
  failed: "The agent run failed.",
  interrupted: "The agent stopped before finishing.",
  cancelled: "The scheduled message was removed before the agent read it.",
  rolled_back: "The agent’s turn was rolled back.",
};

const isKey = ({ organizationId, userId, id }: Key) =>
  and(eq(tasks.organizationId, organizationId), eq(tasks.userId, userId), eq(tasks.id, id));
const isDue = (now: Date) => and(eq(tasks.enabled, true), lte(tasks.nextRunAt, now), ne(tasks.lastRunStatus, "running"));
const isOwner = ({ organizationId, userId }: Owner) => and(eq(tasks.organizationId, organizationId), eq(tasks.userId, userId));
const isRun = (key: Key, { commandId }: ScheduledRun) => and(isKey(key), sql`${tasks.run} ->> 'commandId' = ${commandId}`);
const inThread = (threadId: string) => sql`${tasks.run} ->> 'threadId' = ${threadId}`;

function refuse(message: string, taskId?: string): never {
  throw new ScheduledTaskError({ message, ...(taskId ? { taskId: taskId as ScheduledTask["id"] } : {}) });
}

function toTaskError(error: unknown) {
  if (error instanceof ScheduledTaskError || error instanceof EnvironmentAuthorizationError) return error;
  if (error instanceof T3CloudError) return new ScheduledTaskError({ message: error.message });
  console.error("[t3cloud] schedule request failed", error);
  return new ScheduledTaskError({ message: "Could not process the scheduled task request. Try again." });
}

function latestContinuation(first: Runs[number], runs: Runs) {
  let current = first;
  for (const run of [...runs].sort((a, b) => a.ordinal - b.ordinal)) {
    const continued = run.restartContinuationOfRunId ?? run.usageLimitContinuationOfRunId ?? run.manualContinuationOfRunId;
    if (continued === current.id && !(run.status === "cancelled" && run.startedAt === null)) current = run;
  }
  return current;
}

export class ScheduledTasks {
  readonly clock = { now: () => new Date(), timeZone: serverTimeZone };
  readonly timing = { startWithinMs: 10 * 60_000 };
  private readonly changes = Effect.runSync(PubSub.unbounded<string>());
  private readonly running = new Set<Promise<void>>();
  private readonly starting = new Map<string, number>();
  private readonly followed = new Set<string>();
  private readonly checks = new Map<string, { again: boolean }>();
  private readonly seen = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private stopping = false;

  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
    private readonly door: ThreadDoor,
  ) {
    fleet.onThreadShell(({ threadId, shell }) => this.threadChanged(threadId, shell));
    fleet.onThreadGone((threadId) => {
      void this.threadGone(threadId).catch((error) => console.error("[t3cloud] could not remove a deleted thread's schedules", error));
    });
  }

  async load() {
    const rows = await this.svc.db.select({ run: tasks.run }).from(tasks).where(and(eq(tasks.lastRunInProgress, true), isNotNull(tasks.run)));
    for (const { run } of rows) this.followed.add(run!.threadId);
  }

  async start() {
    await this.moveToThisTimeZone();
    const interrupted = await this.svc.db.select().from(tasks).where(eq(tasks.lastRunStatus, "running"));
    for (const row of interrupted) this.track(this.resume(row));
    this.timer = setInterval(() => void this.tick().catch((error) => console.error("[t3cloud] schedules", error)), TICK_MS);
  }

  stop() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
  }

  async settled() {
    while (this.running.size) await Promise.all(this.running);
  }

  private track(run: Promise<void>) {
    const tracked: Promise<void> = run
      .catch((error) => {
        if (!this.stopping) console.error("[t3cloud] scheduled run", error);
      })
      .finally(() => this.running.delete(tracked));
    this.running.add(tracked);
    return tracked;
  }

  private announce(owner: Owner) {
    Effect.runSync(PubSub.publish(this.changes, ownerKey(owner)));
  }

  private async moveToThisTimeZone() {
    const now = this.clock.now();
    const rows = await this.svc.db.select().from(tasks).where(and(eq(tasks.enabled, true), isNotNull(tasks.nextRunAt)));
    for (const row of rows) {
      const slot = slotInZone(row.schedule as Schedule, row.nextRunAt!, now, this.clock.timeZone());
      if (slot.getTime() !== row.nextRunAt!.getTime()) await this.svc.db.update(tasks).set({ nextRunAt: slot }).where(isKey(row));
    }
  }

  private async toTask(row: Row): Promise<Task> {
    const { title, prompt } = await this.read(row);
    return {
      ...(row.options as Pick<Task, "workspaceStrategy" | "modelSelection" | "runtimeMode" | "interactionMode" | "createdBy" | "creationSource">),
      id: row.id,
      title,
      prompt,
      enabled: row.enabled,
      schedule: row.schedule as Task["schedule"],
      projectId: row.projectId,
      threadId: row.threadId,
      threadMode: row.threadMode,
      sendMode: row.sendMode,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      nextRunAt: row.nextRunAt?.toISOString() ?? null,
      lastRunAt: row.lastRunAt?.toISOString() ?? null,
      lastRunStatus: row.lastRunStatus,
      lastRunError: row.lastRunError,
      ...(row.lastRunQueued ? { lastRunQueued: true } : {}),
      ...(row.lastRunInProgress ? { lastRunInProgress: true } : {}),
      runCount: row.runCount,
    };
  }

  private async read(row: Row) {
    const cipher = await this.svc.keys.cipher(row.organizationId);
    return JSON.parse(cipher.open(row.content, purpose.scheduledTask(row, row.id))) as { title: string; prompt: string };
  }

  async list(owner: Owner) {
    const rows = await this.svc.db.select().from(tasks).where(isOwner(owner)).orderBy(desc(tasks.createdAt), asc(tasks.id));
    return { tasks: await Promise.all(rows.map((row) => this.toTask(row))), timeZone: this.clock.timeZone() };
  }

  answer(owner: Owner, method: string, payload: Record<string, unknown>) {
    const ask = (run: () => Promise<unknown>) => Effect.tryPromise({ try: run, catch: toTaskError });
    const id = String(payload.id);
    switch (method) {
      case "scheduledTasks.subscribe":
        return this.subscribe(owner);
      case "scheduledTasks.upsert":
        return ask(() => this.upsert(owner, payload as unknown as ScheduledTaskUpsertInput));
      case "scheduledTasks.setEnabled":
        return ask(() => this.setEnabled(owner, id, payload.enabled === true));
      case "scheduledTasks.delete":
        return ask(() => this.delete(owner, id));
      case "scheduledTasks.runNow":
        return ask(() => this.runNow(owner, id));
      default:
        return null;
    }
  }

  private subscribe(owner: Owner) {
    const key = ownerKey(owner);
    const read = () => Effect.promise(() => this.list(owner));
    return Stream.unwrap(Effect.map(PubSub.subscribe(this.changes), (subscription) => Stream.concat(
      Stream.fromEffect(read()),
      Stream.fromSubscription(subscription).pipe(
        Stream.filter((changed) => changed === key),
        Stream.filterEffect(() => Effect.promise(() => isMember(this.svc.db, owner.organizationId, owner.userId))),
        Stream.mapEffect(read),
      ),
    )));
  }

  private async destination(owner: Owner, threadId: string, projectId: string, taskId: string) {
    const [thread] = await this.svc.db
      .select({ projectId: schema.thread.projectId, archived: schema.thread.archived })
      .from(schema.thread)
      .where(and(eq(schema.thread.id, threadId), eq(schema.thread.organizationId, owner.organizationId), eq(schema.thread.ownerUserId, owner.userId)));
    if (!thread) return refuse("Thread not found. Choose another thread.", taskId);
    if (thread.archived) return refuse("This thread is archived. Unarchive it or choose another thread.", taskId);
    if (thread.projectId !== projectId) return refuse("Choose a thread in the selected project.", taskId);
  }

  private async upsert(owner: Owner, input: ScheduledTaskUpsertInput) {
    const id = input.id ?? `scheduled-task:${input.commandId ?? crypto.randomUUID()}`;
    const key = { ...ownerOf(owner), id };
    if (id.length > MAX_ID_LENGTH) refuse("The scheduled task ID exceeds 200 characters.");
    if (input.schedule.type === "webhook") return refuse("t3cloud does not support webhooks for scheduled tasks. Choose an interval, a time of day or a date.", id);
    if (input.gateScript) refuse("t3cloud cannot run a command before a scheduled task. Remove the command or describe the check in the prompt.", id);
    if (input.prompt.length > MAX_PROMPT_LENGTH) refuse("Shorten the prompt to 120,000 characters or fewer.", id);
    const project = await resolveProject(this.svc, owner.organizationId, input.projectId);
    if (!project) return refuse("Project not found. Choose a project in one of your t3cloud environments.", id);
    const refusal = await this.door.refusal(project.environmentId, { modelSelection: input.modelSelection });
    if (refusal) refuse(refusal, id);
    const [before] = await this.svc.db.select({ threadId: tasks.threadId }).from(tasks).where(isKey(key));
    if (input.threadId && input.threadId !== before?.threadId && input.threadMode !== "new_thread")
      await this.destination(owner, input.threadId, input.projectId, id);

    const schedule: Schedule = input.schedule.type === "once" ? { type: "once", runAt: new Date(input.schedule.runAt).toISOString() } : input.schedule;
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    const content = cipher.seal(JSON.stringify({ title: input.title, prompt: input.prompt }), purpose.scheduledTask(owner, id));
    const now = this.clock.now();
    const saved = await this.svc.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${["scheduled-tasks", owner.organizationId, owner.userId].join(":")}, 0))`);
      const [existing] = await tx.select().from(tasks).where(isKey(key)).for("update");
      if (input.requireExisting && !existing) refuse(NOT_FOUND, id);
      if (!existing) {
        const [held] = await tx.select({ count: count() }).from(tasks).where(isOwner(owner));
        if (held!.count >= MAX_TASKS_PER_PERSON) refuse(`You’ve reached the limit of ${MAX_TASKS_PER_PERSON} scheduled tasks. Delete a task before adding another.`);
      }
      const storedMode = existing?.threadMode ?? "new_thread";
      const threadMode = input.threadMode ?? (storedMode === "new_thread" && input.threadId ? "continue" : storedMode);
      const kept = input.threadId ?? (input.unbindThread ? null : (existing?.threadId ?? null));
      const leftItsProject = existing !== undefined && existing.projectId !== input.projectId && kept === existing.threadId;
      const unchanged = existing?.enabled === input.enabled && sameSchedule(existing.schedule as Schedule, schedule);
      const next = input.enabled ? nextRun(schedule, now, this.clock.timeZone()) : null;
      if (!unchanged && input.enabled && !next) refuse("That time has passed. Choose a future time.", id);
      const values = {
        projectId: input.projectId,
        threadId: threadMode === "new_thread" || leftItsProject ? null : kept,
        content,
        schedule: schedule as Row["schedule"],
        options: {
          workspaceStrategy: input.workspaceStrategy,
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          createdBy: "user",
          creationSource: existing?.options.creationSource ?? input.creationSource ?? "web",
        },
        threadMode,
        sendMode: input.sendMode ?? existing?.sendMode ?? ("queue" as const),
        enabled: input.enabled,
        nextRunAt: unchanged ? existing!.nextRunAt : next,
        updatedAt: now,
      };
      const [row] = await tx.insert(tasks).values({ ...key, ...values, createdAt: now })
        .onConflictDoUpdate({ target: [tasks.organizationId, tasks.userId, tasks.id], set: values }).returning();
      return row!;
    });
    this.announce(owner);
    return { task: await this.toTask(saved) };
  }

  private async setEnabled(owner: Owner, id: string, enabled: boolean) {
    const key = { ...ownerOf(owner), id };
    const row = await this.svc.db.transaction(async (tx) => {
      const [existing] = await tx.select().from(tasks).where(isKey(key)).for("update");
      if (!existing) return refuse(NOT_FOUND, id);
      if (existing.enabled === enabled) return existing;
      const now = this.clock.now();
      const next = enabled ? nextRun(existing.schedule as Schedule, now, this.clock.timeZone()) : null;
      if (enabled && !next) refuse("That time has passed. Choose a future time.", id);
      const [updated] = await tx.update(tasks).set({ enabled, nextRunAt: next, updatedAt: now }).where(isKey(key)).returning();
      return updated!;
    });
    this.announce(owner);
    return { task: await this.toTask(row) };
  }

  private async delete(owner: Owner, id: string) {
    const removed = await this.svc.db.delete(tasks).where(isKey({ ...ownerOf(owner), id })).returning({ id: tasks.id });
    if (removed.length) this.announce(owner);
    return { id };
  }

  private async runNow(owner: Owner, id: string) {
    const key = { ...ownerOf(owner), id };
    const now = this.clock.now();
    const claimed = await this.svc.db.transaction(async (tx) => {
      const [row] = await tx.select().from(tasks).where(isKey(key)).for("update");
      if (!row) return refuse(NOT_FOUND, id);
      if (row.lastRunStatus === "running") return refuse("This scheduled task is already running.", id);
      const [updated] = await tx.update(tasks).set(this.claim(row, "manual", now)).where(isKey(key)).returning();
      return updated!;
    });
    this.announce(owner);
    await this.track(this.carryOut(claimed, claimed.run!));
    const [after] = await this.svc.db.select().from(tasks).where(isKey(key));
    return { task: await this.toTask(after ?? claimed) };
  }

  private claim(row: Row, trigger: ScheduledRun["trigger"], now: Date) {
    const fire = `${row.id}:${now.getTime()}:${trigger}`;
    const run: ScheduledRun = {
      commandId: `scheduled-task:${fire}`,
      messageId: `scheduled-task-message:${fire}`,
      threadId: row.threadId ?? crypto.randomUUID(),
      launched: row.threadId !== null,
      trigger,
      dueAt: trigger === "scheduled" ? row.nextRunAt!.toISOString() : null,
    };
    return {
      run,
      lastRunStatus: "running" as const,
      lastRunError: null,
      lastRunQueued: false,
      lastRunInProgress: false,
      lastRunAt: now,
      updatedAt: now,
      nextRunAt: row.enabled ? nextRun(row.schedule as Schedule, now, this.clock.timeZone(), trigger === "scheduled" ? row.nextRunAt : null) : null,
    };
  }

  async tick() {
    if (this.ticking || this.stopping) return;
    this.ticking = true;
    try {
      await this.startDue();
    } finally {
      this.ticking = false;
    }
  }

  private async nextInTurn(now: Date) {
    const busy = (userId: string) => this.starting.get(userId) ?? 0;
    const free = MAX_STARTING - [...this.starting.values()].reduce((sum, runs) => sum + runs, 0);
    if (free <= 0) return [];
    const ranked = this.svc.db
      .select({
        organizationId: tasks.organizationId,
        userId: tasks.userId,
        id: tasks.id,
        nextRunAt: tasks.nextRunAt,
        place: sql<number>`row_number() over (partition by ${tasks.userId} order by ${tasks.nextRunAt}, ${tasks.id})`.mapWith(Number).as("place"),
      })
      .from(tasks)
      .where(isDue(now))
      .as("ranked");
    const waiting = await this.svc.db.select().from(ranked).where(lte(ranked.place, MAX_STARTING_PER_PERSON)).orderBy(asc(ranked.place), asc(ranked.nextRunAt));
    return waiting.filter(({ userId, place }) => place + busy(userId) <= MAX_STARTING_PER_PERSON).slice(0, free);
  }

  private async startDue() {
    const now = this.clock.now();
    const zone = this.clock.timeZone();
    const chosen = await this.nextInTurn(now);
    if (!chosen.length) return;
    const changed: Row[] = [];
    const claimed = await this.svc.db.transaction(async (tx) => {
      const due = await tx.select().from(tasks)
        .where(and(isDue(now), or(...chosen.map(isKey))))
        .orderBy(asc(tasks.nextRunAt)).for("update", { skipLocked: true });
      const runs: Row[] = [];
      for (const row of due) {
        const schedule = row.schedule as Schedule;
        const next = nextRun(schedule, now, zone, row.nextRunAt);
        const skip = missed(schedule, row.nextRunAt!, now, zone)
          ? { nextRunAt: next, updatedAt: now, lastRunStatus: "failed" as const, lastRunError: MISSED, lastRunQueued: false, lastRunInProgress: false }
          : (await this.stillQueued(row)) ? { nextRunAt: next, updatedAt: now } : null;
        const [updated] = await tx.update(tasks).set(skip ?? this.claim(row, "scheduled", now)).where(isKey(row)).returning();
        changed.push(updated!);
        if (!skip) runs.push(updated!);
      }
      return runs;
    });
    for (const row of changed) this.announce(row);
    for (const row of claimed) this.track(this.takingATurn(row.userId, () => this.carryOut(row, row.run!)));
  }

  private async takingATurn(userId: string, start: () => Promise<void>) {
    this.starting.set(userId, (this.starting.get(userId) ?? 0) + 1);
    try {
      await start();
    } finally {
      const left = this.starting.get(userId)! - 1;
      if (left) this.starting.set(userId, left);
      else this.starting.delete(userId);
    }
  }

  private async stillQueued(row: Row) {
    if (!row.lastRunQueued || !row.threadId || row.schedule.type === "once") return false;
    if (this.fleet.isAwake(row.threadId)) return true;
    const [thread] = await this.svc.db.select({ shell: schema.thread.shell }).from(schema.thread).where(eq(schema.thread.id, row.threadId));
    return Boolean(thread?.shell?.pendingRuntimeRequest);
  }

  private async resume(row: Row) {
    const run = row.run;
    if (!run) return this.finish(row, { commandId: "" } as ScheduledRun, INTERRUPTED);
    if (run.launched) return this.carryOut(row, run);
    await this.fleet.deleteThread(run.threadId).catch(() => undefined);
    if (run.dueAt && missed(row.schedule as Schedule, new Date(run.dueAt), this.clock.now(), this.clock.timeZone()))
      return this.finish(row, run, INTERRUPTED);
    const again = { ...run, threadId: crypto.randomUUID() };
    await this.svc.db.update(tasks).set({ run: again }).where(isRun(row, run));
    return this.carryOut(row, again);
  }

  private async carryOut(row: Row, run: ScheduledRun) {
    const { promise: tooLate, reject } = Promise.withResolvers<never>();
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reject(new Error(TOO_SLOW));
    }, this.timing.startWithinMs);
    try {
      await Promise.race([this.launchAndSend(row, run, () => expired), tooLate]);
      await this.finish(row, run, null);
    } catch (error) {
      if (this.stopping) return;
      await this.finish(row, run, errorText(error).slice(0, MAX_ERROR_LENGTH) || "The run could not start.");
    } finally {
      clearTimeout(timer);
    }
  }

  private async launchAndSend(row: Row, run: ScheduledRun, expired: () => boolean) {
    if (!(await isMember(this.svc.db, row.organizationId, row.userId))) {
      await this.svc.db.update(tasks).set({ enabled: false, nextRunAt: null }).where(isKey(row));
      throw new Error(LEFT);
    }
    const owner = ownerOf(row);
    const { title, prompt } = await this.read(row);
    const { workspaceStrategy, modelSelection, runtimeMode, interactionMode, creationSource } = row.options;
    if (!run.launched) {
      await this.door.launch(owner, {
        commandId: `${run.commandId}:thread`,
        threadId: run.threadId,
        projectId: row.projectId,
        title,
        modelSelection,
        runtimeMode,
        interactionMode,
        workspaceStrategy,
        creationSource,
      });
      if (expired()) return void (await this.fleet.deleteThread(run.threadId));
      await this.svc.db.update(tasks).set({ run: { ...run, launched: true } }).where(isRun(row, run));
    } else await this.requireOpen(run.threadId);
    if (row.threadId === null && row.threadMode !== "new_thread") await this.bind(row, run.threadId);
    const delivery = await this.delivery(row, run.threadId);
    if (expired()) return;
    await this.door.dispatch(owner, {
      type: "message.dispatch",
      commandId: run.commandId,
      threadId: run.threadId,
      messageId: run.messageId,
      scheduledTaskId: row.id,
      text: prompt,
      attachments: [],
      createdBy: "user",
      creationSource,
      ...(row.threadMode === "fresh_session" && row.threadId !== null ? { freshContext: true } : {}),
      ...delivery,
    });
  }

  private async requireOpen(threadId: string) {
    const [thread] = await this.svc.db.select({ archived: schema.thread.archived }).from(schema.thread).where(eq(schema.thread.id, threadId));
    if (!thread) throw new Error("The thread for this scheduled task was deleted.");
    if (thread.archived) throw new Error("The thread for this scheduled task is archived. Unarchive it or choose another thread.");
  }

  private bind(row: Row, threadId: string) {
    return this.svc.db.update(tasks).set({ threadId })
      .where(and(isKey(row), eq(tasks.projectId, row.projectId), sql`${tasks.threadId} is null`, ne(tasks.threadMode, "new_thread")));
  }

  private async delivery(row: Row, threadId: string) {
    if (row.threadMode !== "continue" || row.sendMode !== "auto") return { dispatchMode: { type: "queue_after_active" }, explicitQueue: true };
    const { runs } = await this.projection(threadId);
    const active = runs.findLast((run) => run.status === "running");
    return {
      deliveryIntent: "auto",
      dispatchMode: active ? { type: "steer_active", targetRunId: active.id } : { type: "start_immediately" },
    };
  }

  private async projection(threadId: string) {
    const client = await this.fleet.clientFor(threadId);
    return Effect.runPromise(
      (client["orchestration.getThreadProjection"]!({ threadId, fields: ["runs", "messages"] }) as Effect.Effect<OrchestrationV2ThreadProjection, unknown>).pipe(Effect.timeout(PROJECTION_WITHIN)),
    );
  }

  private async finish(row: Row, run: ScheduledRun, error: string | null) {
    const sent = error === null;
    if (sent) this.followed.add(run.threadId);
    await this.svc.db.update(tasks)
      .set({
        lastRunStatus: sent ? "succeeded" : "failed",
        lastRunError: error,
        lastRunInProgress: sent,
        runCount: sql`${tasks.runCount} + 1`,
        updatedAt: this.clock.now(),
      })
      .where(and(isKey(row), eq(tasks.lastRunStatus, "running"), run.commandId ? sql`${tasks.run} ->> 'commandId' = ${run.commandId}` : undefined));
    this.announce(row);
    if (sent) await this.check(run.threadId);
  }

  private threadChanged(threadId: string, shell: Record<string, unknown>) {
    if (!this.followed.has(threadId)) return;
    const state = JSON.stringify([shell.latestRunId, shell.activeRunId, shell.status, shell.activityRunStatus]);
    if (this.seen.get(threadId) === state) return;
    this.seen.set(threadId, state);
    void this.check(threadId);
  }

  private async check(threadId: string) {
    const checking = this.checks.get(threadId);
    if (checking) {
      checking.again = true;
      return;
    }
    const mine = { again: true };
    this.checks.set(threadId, mine);
    try {
      while (mine.again && !this.stopping) {
        mine.again = false;
        await this.recordOutcomes(threadId);
      }
    } catch (error) {
      this.seen.delete(threadId);
      if (!this.stopping) console.error("[t3cloud] could not read how a scheduled run ended", error);
    } finally {
      this.checks.delete(threadId);
    }
  }

  private unfollow(threadId: string) {
    this.followed.delete(threadId);
    this.seen.delete(threadId);
  }

  private async recordOutcomes(threadId: string) {
    const rows = await this.svc.db.select().from(tasks).where(and(eq(tasks.lastRunInProgress, true), inThread(threadId)));
    if (!rows.length) {
      const [starting] = await this.svc.db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.lastRunStatus, "running"), inThread(threadId)));
      if (!starting) this.unfollow(threadId);
      return;
    }
    if (!this.fleet.isAwake(threadId)) return;
    const { runs, messages } = await this.projection(threadId);
    for (const row of rows) {
      const run = row.run!;
      const runId = messages.find((message) => message.id === run.messageId)?.runId;
      const first = runs.find((candidate) => (runId ? candidate.id === runId : candidate.userMessageId === run.messageId));
      const { status } = first ? latestContinuation(first, runs) : { status: "cancelled" as const };
      const failure = UNSUCCESSFUL[status];
      const queued = status === "queued";
      if (status !== "completed" && !failure) {
        if (row.lastRunQueued === queued) continue;
        await this.svc.db.update(tasks).set({ lastRunQueued: queued }).where(isRun(row, run));
      } else if (status === "completed" && row.schedule.type === "once" && row.lastRunAt! >= new Date(String(row.schedule.runAt)))
        await this.svc.db.delete(tasks).where(and(isRun(row, run), sql`${tasks.nextRunAt} is null`, sql`${tasks.schedule} ->> 'runAt' = ${String(row.schedule.runAt)}`));
      else
        await this.svc.db.update(tasks)
          .set({ lastRunInProgress: false, lastRunQueued: false, ...(failure ? { lastRunStatus: "failed" as const, lastRunError: failure } : {}) })
          .where(isRun(row, run));
      this.announce(row);
    }
  }

  private async threadGone(threadId: string) {
    this.unfollow(threadId);
    const removed = await this.svc.db.delete(tasks).where(eq(tasks.threadId, threadId)).returning();
    const ended = await this.svc.db.update(tasks).set({ lastRunInProgress: false, lastRunQueued: false })
      .where(and(eq(tasks.lastRunInProgress, true), inThread(threadId))).returning();
    for (const row of [...removed, ...ended]) this.announce(row);
  }
}

const ownerOf = ({ organizationId, userId }: Owner): Owner => ({ organizationId, userId });
