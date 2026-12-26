import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { DEFAULT_RESOURCES, SANDBOX_PROVIDERS, type SandboxProviderId, type SandboxRate, type SandboxSize } from "@t3cloud/contract";
import type { Database } from "@t3cloud/db";
import * as schema from "@t3cloud/db/schema";
import type { SandboxHost, UsageKind } from "@t3cloud/db/schema";

const BEAT_MS = 60_000;
const { sandboxUsage } = schema;

export type Rates = Partial<Record<SandboxProviderId, SandboxRate>>;

export interface SandboxUse {
  readonly sandboxId: string;
  readonly organizationId: string;
  readonly userId: string | null;
  readonly environmentId: string;
  readonly threadId: string | null;
  readonly kind: UsageKind;
  readonly sandboxProvider: SandboxHost;
  readonly resources: SandboxSize;
}

export interface Figures {
  readonly hours: number;
  readonly unpricedHours: number;
  readonly estimatedUsd: number | null;
}

export const currentMonth = (now = new Date()) => now.toISOString().slice(0, 7);

function boundsOf(month: string) {
  const start = new Date(`${month}-01T00:00:00.000Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

const rateOf = (host: SandboxHost, rates: Rates): SandboxRate | null =>
  host === "local" ? null : (rates[host] ?? SANDBOX_PROVIDERS[host]?.price ?? null);

export function hourlyUsd(host: SandboxHost, { cpus, memoryGb, diskGb }: SandboxSize, rates: Rates) {
  const rate = rateOf(host, rates);
  return rate && cpus * rate.vcpuHour + memoryGb * rate.memoryGbHour + diskGb * rate.diskGbHour;
}

export type UsedHours = Awaited<ReturnType<UsageLog["month"]>>[number];

export function figuresOf(rows: readonly UsedHours[], rates: Rates): Figures {
  let hours = 0;
  let unpricedHours = 0;
  let usd = 0;
  for (const row of rows) {
    const hourly = hourlyUsd(row.sandboxProvider, row, rates);
    hours += row.hours;
    if (hourly === null) unpricedHours += row.hours;
    else usd += hourly * row.hours;
  }
  return { hours, unpricedHours, estimatedUsd: hours > 0 && unpricedHours === hours ? null : usd };
}

export class UsageLog {
  private readonly watched = new Set<string>();
  private lastBeat = Date.now();

  constructor(private readonly db: Database) {}

  private async record(work: () => Promise<unknown>) {
    await work().catch((error) => console.error("[t3cloud] could not record how long a sandbox runs", error));
  }

  started({ resources, ...use }: SandboxUse) {
    this.watched.add(use.sandboxId);
    const now = new Date();
    return this.record(() => this.db.insert(sandboxUsage)
      .values({ ...use, cpus: resources.cpus, memoryGb: resources.memoryGb, diskGb: resources.diskGb, startedAt: now, lastSeenAt: now })
      .onConflictDoUpdate({ target: sandboxUsage.sandboxId, targetWhere: isNull(sandboxUsage.endedAt), set: { lastSeenAt: now } }));
  }

  runningThread(
    sandbox: Pick<typeof schema.sandbox.$inferSelect, "id" | "sandboxProvider">,
    thread: Pick<typeof schema.thread.$inferSelect, "id" | "organizationId" | "ownerUserId" | "environmentId" | "buildId">,
  ) {
    return this.record(async () => {
      const [build] = thread.buildId
        ? await this.db.select({ settings: schema.build.settings }).from(schema.build).where(eq(schema.build.id, thread.buildId))
        : [];
      await this.started({
        sandboxId: sandbox.id, organizationId: thread.organizationId, userId: thread.ownerUserId, environmentId: thread.environmentId,
        threadId: thread.id, kind: "thread", sandboxProvider: sandbox.sandboxProvider, resources: build?.settings.resources ?? DEFAULT_RESOURCES,
      });
    });
  }

  private change(sandboxIds: readonly string[], set: Parameters<ReturnType<Database["update"]>["set"]>[0]) {
    return this.record(async () => {
      if (sandboxIds.length)
        await this.db.update(sandboxUsage).set(set).where(and(inArray(sandboxUsage.sandboxId, [...sandboxIds]), isNull(sandboxUsage.endedAt)));
    });
  }

  claimed(sandboxId: string, threadId: string) {
    return this.change([sandboxId], { threadId, kind: "thread" });
  }

  seen(...sandboxIds: string[]) {
    return this.change(sandboxIds, { lastSeenAt: new Date() });
  }

  async beat(checkedElsewhere: ReadonlySet<string>) {
    if (Date.now() - this.lastBeat < BEAT_MS) return;
    this.lastBeat = Date.now();
    await this.seen(...[...this.watched].filter((id) => !checkedElsewhere.has(id)));
  }

  async stopped(sandboxId: string) {
    if (!this.watched.delete(sandboxId)) return this.foundStopped(sandboxId);
    const now = new Date();
    await this.change([sandboxId], { lastSeenAt: now, endedAt: now });
  }

  foundStopped(sandboxId: string) {
    this.watched.delete(sandboxId);
    return this.change([sandboxId], { endedAt: sql`${sandboxUsage.lastSeenAt}` });
  }

  async outOfReach(sandboxId: string) {
    if (this.watched.delete(sandboxId)) await this.seen(sandboxId);
  }

  async leave() {
    const left = [...this.watched];
    this.watched.clear();
    await this.seen(...left);
  }

  async month(organizationId: string, month: string) {
    const { start, end } = boundsOf(month);
    const stop = sql`coalesce(${sandboxUsage.endedAt}, ${sandboxUsage.lastSeenAt})`;
    const { userId, environmentId, threadId, sandboxProvider, cpus, memoryGb, diskGb } = sandboxUsage;
    return this.db
      .select({
        userId, environmentId, threadId, sandboxProvider, cpus, memoryGb, diskGb,
        hours: sql<number>`sum(extract(epoch from least(${stop}, ${end}::timestamptz) - greatest(${sandboxUsage.startedAt}, ${start}::timestamptz)))::float8 / 3600`.mapWith(Number),
      })
      .from(sandboxUsage)
      .where(and(
        eq(sandboxUsage.organizationId, organizationId),
        sql`${sandboxUsage.startedAt} < ${end}::timestamptz`,
        sql`${stop} > ${start}::timestamptz`,
      ))
      .groupBy(userId, environmentId, threadId, sandboxProvider, cpus, memoryGb, diskGb);
  }
}
