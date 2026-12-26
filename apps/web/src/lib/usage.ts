import { SANDBOX_PROVIDER_IDS, SANDBOX_PROVIDERS, type OutputOf, type SandboxProviderId, type usageGet, type usageLimits } from "@t3cloud/contract";

export type UsageValue = OutputOf<typeof usageGet>;
export type LimitsValue = OutputOf<typeof usageLimits>;
export type Rate = LimitsValue["rates"][number];

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const monthName = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

export function estimate(value: number | null) {
  if (value === null) return "No rate available";
  return value > 0 && value < 0.01 ? "< $0.01" : `~${usd.format(value)}`;
}

export function hours(value: number) {
  return value > 0 && value < 0.1 ? "< 0.1 h" : `${number.format(value)} h`;
}

export function recentMonths(now: Date, count: number) {
  return Array.from({ length: count }, (_, back) => {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    return { value: start.toISOString().slice(0, 7), label: monthName.format(start) };
  });
}

export function numberOrNull(text: string) {
  return text.trim() === "" ? null : Number(text);
}

export const withRate = (rates: readonly Rate[], rate: Rate) => [...rates.filter(({ provider }) => provider !== rate.provider), rate];

export const withoutRate = (rates: readonly Rate[], provider: SandboxProviderId) => rates.filter((rate) => rate.provider !== provider);

export const ratedProviders = SANDBOX_PROVIDER_IDS.map((id) => ({ id, name: SANDBOX_PROVIDERS[id].name, price: SANDBOX_PROVIDERS[id].price }));
