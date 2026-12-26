import { expect, test } from "bun:test";
import { estimate, hours, numberOrNull, recentMonths, withoutRate, withRate } from "../src/lib/usage.ts";

test("amounts always read as estimates, and an unknown price is not shown as free", () => {
  expect([null, 0, 0.004, 12.345].map(estimate)).toEqual(["No rate available", "~$0.00", "< $0.01", "~$12.35"]);
  expect([0, 0.02, 1.25, 1234].map(hours)).toEqual(["0 h", "< 0.1 h", "1.3 h", "1,234 h"]);
});

test("the months offered go back over the new year", () => {
  expect(recentMonths(new Date("2027-01-31T23:00:00Z"), 3)).toEqual([
    { value: "2027-01", label: "January 2027" }, { value: "2026-12", label: "December 2026" }, { value: "2026-11", label: "November 2026" },
  ]);
});

test("an empty field removes a limit and a zero keeps one", () => {
  expect(["", "  ", "0", "2.5"].map(numberOrNull)).toEqual([null, null, 0, 2.5]);
  expect(numberOrNull("abc")).toBeNaN();
});

test("a provider has one rate at most", () => {
  const rate = { provider: "vercel", vcpuHour: 1, memoryGbHour: 0, diskGbHour: 0 } as const;
  const changed = withRate([rate], { ...rate, vcpuHour: 2 });
  expect(changed).toEqual([{ ...rate, vcpuHour: 2 }]);
  expect(withoutRate(changed, "vercel")).toEqual([]);
});
