import { and, eq, inArray } from "drizzle-orm";
import { T3CloudError, type InputOf, type usageSetLimits } from "@t3cloud/contract";
import type { Database } from "@t3cloud/db";
import * as schema from "@t3cloud/db/schema";
import { KeyedQueue } from "./keyed-queue.ts";
import { currentMonth, figuresOf, type Rates, type UsageLog } from "./usage.ts";

const WHERE_TO_CHANGE = "in Usage (or with `t3cloud usage set-limits`)";

export interface Spare {
  readonly free: () => Promise<unknown>;
}

export interface Slot {
  readonly sandboxIds: Set<string>;
  readonly release: () => void;
}

interface Limits {
  readonly maxRunning: number | null;
  readonly monthlyBudgetUsd: number | null;
  readonly monthlyHours: number | null;
  readonly rates: Rates;
}

const NO_LIMITS: Limits = { maxRunning: null, monthlyBudgetUsd: null, monthlyHours: null, rates: {} };

const reached = (message: string) => new T3CloudError("limit_reached", message);

export const isLimit = (error: unknown): error is T3CloudError => error instanceof T3CloudError && error.code === "limit_reached";

export class SandboxLimits {
  private readonly admissions = new KeyedQueue();
  private readonly slots = new Map<string, Set<Slot>>();

  constructor(
    private readonly db: Database,
    private readonly usage: UsageLog,
    private readonly sparesOf: (organizationId: string) => readonly Spare[],
  ) {}

  async read(organizationId: string): Promise<Limits> {
    const [row] = await this.db.select().from(schema.usageLimits).where(eq(schema.usageLimits.organizationId, organizationId));
    return row ?? NO_LIMITS;
  }

  async change(organizationId: string, { rates, ...limits }: InputOf<typeof usageSetLimits>) {
    const values = {
      ...limits,
      ...(rates ? { rates: Object.fromEntries(rates.map(({ provider, ...rate }) => [provider, rate])) as Rates } : {}),
      updatedAt: new Date(),
    };
    await this.db.insert(schema.usageLimits).values({ organizationId, ...values })
      .onConflictDoUpdate({ target: schema.usageLimits.organizationId, set: values });
  }

  async checkMonth(organizationId: string, known?: Limits) {
    const { monthlyBudgetUsd, monthlyHours, rates } = known ?? (await this.read(organizationId));
    if (monthlyBudgetUsd === null && monthlyHours === null) return;
    const { hours, estimatedUsd } = figuresOf(await this.usage.month(organizationId, currentMonth()), rates);
    if (monthlyBudgetUsd !== null && (estimatedUsd ?? 0) >= monthlyBudgetUsd)
      throw reached(`This month's sandbox budget of $${monthlyBudgetUsd} is used up, by t3cloud's estimate. Change it ${WHERE_TO_CHANGE}.`);
    if (monthlyHours !== null && hours >= monthlyHours)
      throw reached(`This month's limit of ${monthlyHours} sandbox hours is used up. Change it ${WHERE_TO_CHANGE}.`);
  }

  admit(organizationId: string, { mayMakeRoom, sandboxId }: { readonly mayMakeRoom: boolean; readonly sandboxId?: string }): Promise<Slot> {
    return this.admissions.run(organizationId, async () => {
      const limits = await this.read(organizationId);
      await this.checkMonth(organizationId, limits);
      if (limits.maxRunning !== null) await this.waitForRoom(organizationId, limits.maxRunning, mayMakeRoom, sandboxId);
      return this.take(organizationId, sandboxId);
    });
  }

  private take(organizationId: string, sandboxId: string = crypto.randomUUID()): Slot {
    const taken = this.slots.get(organizationId) ?? new Set();
    this.slots.set(organizationId, taken);
    const slot: Slot = {
      sandboxIds: new Set([sandboxId]),
      release: () => {
        taken.delete(slot);
        if (!taken.size && this.slots.get(organizationId) === taken) this.slots.delete(organizationId);
      },
    };
    taken.add(slot);
    return slot;
  }

  async running(organizationId: string, except?: string) {
    const taken = [...(this.slots.get(organizationId) ?? [])];
    const counted = new Set(taken.flatMap(({ sandboxIds }) => [...sandboxIds]));
    const rows = await this.db.select({ id: schema.sandbox.id }).from(schema.sandbox)
      .where(and(eq(schema.sandbox.organizationId, organizationId), inArray(schema.sandbox.state, ["starting", "awake"])));
    return taken.length + rows.filter(({ id }) => id !== except && !counted.has(id)).length;
  }

  private async waitForRoom(organizationId: string, maxRunning: number, mayMakeRoom: boolean, sandboxId?: string) {
    for (;;) {
      const excess = (await this.running(organizationId, sandboxId)) - maxRunning + 1;
      if (excess <= 0) return;
      const spares = mayMakeRoom ? this.sparesOf(organizationId) : [];
      if (spares.length < excess)
        throw reached(`The limit of ${maxRunning} ${maxRunning === 1 ? "sandbox" : "sandboxes"} running at once is reached, and not enough of them are idle. Put a thread to sleep, or change the limit ${WHERE_TO_CHANGE}.`);
      await spares[0]!.free().catch((error) => console.error("[t3cloud] could not make room for another sandbox", error));
    }
  }
}
