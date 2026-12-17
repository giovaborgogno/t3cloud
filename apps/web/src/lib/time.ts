const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" });

export function ago(timestamp: string | null | undefined) {
  if (!timestamp) return "never";
  const seconds = (new Date(timestamp).getTime() - Date.now()) / 1000;
  for (const [unit, size] of units) if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return Math.abs(seconds) < 30 ? "just now" : relative.format(Math.round(seconds), "second");
}

export function exactTime(timestamp: string | null | undefined) {
  if (!timestamp) return undefined;
  return new Date(timestamp).toLocaleString();
}
