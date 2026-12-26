import * as DateTime from "effect/DateTime";

export type Schedule =
  | { readonly type: "interval"; readonly everyMs: number }
  | { readonly type: "fixed_time"; readonly timeOfDay: string; readonly weekdays?: readonly number[] }
  | { readonly type: "once"; readonly runAt: string };

const MINUTE_MS = 60_000;
const HALF_DAY_MS = 12 * 60 * MINUTE_MS;
const MISSED_AFTER_MS = 10 * MINUTE_MS;

export const serverTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const everyMsOf = (schedule: { readonly everyMs: number }) => Math.max(schedule.everyMs, MINUTE_MS);

function nextFixedTime(schedule: Schedule & { type: "fixed_time" }, from: Date, zone: string) {
  const [hour, minute] = schedule.timeOfDay.trim().split(":").map(Number) as [number, number];
  const local = DateTime.makeZonedUnsafe(from, { timeZone: zone });
  const today = DateTime.toParts(local).weekDay;
  for (let offset = -1; offset <= 7; offset++) {
    if (schedule.weekdays?.length && !schedule.weekdays.includes((today + offset + 7) % 7)) continue;
    const slot = DateTime.toEpochMillis(DateTime.mutate(local, (date) => {
      date.setUTCDate(date.getUTCDate() + offset);
      date.setUTCHours(hour, minute, 0, 0);
    }));
    if (slot > from.getTime()) return new Date(slot);
  }
  return null;
}

export function nextRun(schedule: Schedule, from: Date, zone: string, dueAt?: Date | null): Date | null {
  switch (schedule.type) {
    case "once": {
      const runAt = new Date(schedule.runAt);
      return runAt > from ? runAt : null;
    }
    case "interval": {
      const every = everyMsOf(schedule);
      if (!dueAt) return new Date(from.getTime() + every);
      const late = from.getTime() - dueAt.getTime();
      return late < 0 ? dueAt : new Date(from.getTime() + every - (late % every));
    }
    case "fixed_time":
      return nextFixedTime(schedule, from, zone);
  }
}

export function missed(schedule: Schedule, dueAt: Date, now: Date, zone: string) {
  if (schedule.type !== "fixed_time" || now.getTime() - dueAt.getTime() <= MISSED_AFTER_MS) return false;
  const latest = nextFixedTime(schedule, new Date(now.getTime() - MISSED_AFTER_MS - 1), zone);
  return latest === null || latest > now;
}

export function slotInZone(schedule: Schedule, slot: Date, now: Date, zone: string) {
  if (schedule.type !== "fixed_time" || slot <= now) return slot;
  const nearest = nextFixedTime(schedule, new Date(slot.getTime() - HALF_DAY_MS), zone);
  return nearest && nearest > now ? nearest : slot;
}

const daysOf = (weekdays: readonly number[] = []) => {
  const days = [...new Set(weekdays)].sort();
  return days.length === 7 ? "" : days.join();
};

const timeOf = (timeOfDay: string) => timeOfDay.trim().padStart(5, "0");

export function sameSchedule(a: Schedule, b: Schedule) {
  if (a.type === "interval" && b.type === "interval") return everyMsOf(a) === everyMsOf(b);
  if (a.type === "once" && b.type === "once") return Date.parse(a.runAt) === Date.parse(b.runAt);
  if (a.type === "fixed_time" && b.type === "fixed_time")
    return timeOf(a.timeOfDay) === timeOf(b.timeOfDay) && daysOf(a.weekdays) === daysOf(b.weekdays);
  return false;
}
