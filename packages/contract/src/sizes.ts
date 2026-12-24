import * as Schema from "effect/Schema";
import { SANDBOX_PROVIDERS, type SandboxProviderId, type SandboxSize } from "./sandbox-providers.ts";

export const SandboxLimits = Schema.Struct({
  cpus: Schema.Int,
  memoryGb: Schema.Int,
  diskGb: Schema.Int,
}).annotate({
  description: "The largest sandbox the organization's account at the sandbox provider may run, as far as the provider reports it.",
});

export type SandboxLimitsValue = (typeof SandboxLimits)["Type"];

export const FALLBACK_LIMITS: SandboxLimitsValue = { cpus: 8, memoryGb: 8, diskGb: 25 };

export const DEFAULT_RESOURCES = { cpus: 4, memoryGb: 8, diskGb: 10 } as const;

export function initialResources(limits: SandboxLimitsValue | null, provider: SandboxProviderId = "e2b"): SandboxSize {
  if (fixedSizes(provider, limits)) return offeredSize(provider, limits, DEFAULT_RESOURCES);
  const { startsAt } = SANDBOX_PROVIDERS[provider];
  if (startsAt) return { ...startsAt };
  if (!limits) return { ...DEFAULT_RESOURCES };
  const cpus = cpuChoices(limits).filter((value) => value <= DEFAULT_RESOURCES.cpus).at(-1) ?? 1;
  const memoryGb = memoryChoices(limits, cpus).filter((value) => value <= DEFAULT_RESOURCES.memoryGb).at(-1) ?? 1;
  const diskGb = diskChoices(limits).filter((value) => value <= 20).at(-1) ?? 5;
  return { cpus, memoryGb, diskGb };
}

const CPU_STEPS = [1, 2, 4, 8, 16, 32];
const MEMORY_STEPS = [1, 2, 4, 8, 16, 32, 64];
const DISK_STEPS = [5, 10, 20, 25, 50, 100];

export function cpuChoices(limits: SandboxLimitsValue) {
  return CPU_STEPS.filter((cpus) => cpus <= limits.cpus);
}

export function memoryChoices(limits: SandboxLimitsValue, cpus: number) {
  const fitting = MEMORY_STEPS.filter((memoryGb) => memoryGb <= limits.memoryGb);
  const balanced = fitting.filter((memoryGb) => memoryGb * 2 >= cpus && memoryGb <= cpus * 4);
  return balanced.length > 0 ? balanced : fitting.slice(-1);
}

export function diskChoices(limits: SandboxLimitsValue) {
  return DISK_STEPS.filter((diskGb) => diskGb <= limits.diskGb);
}

export function fixedSizes(provider: SandboxProviderId, limits: SandboxLimitsValue | null) {
  const { sizes } = SANDBOX_PROVIDERS[provider];
  if (!sizes || !limits) return sizes;
  const allowed = sizes.filter((size) => size.cpus <= limits.cpus && size.memoryGb <= limits.memoryGb);
  return allowed.length ? allowed : sizes.slice(0, 1);
}

const nearest = (choices: readonly number[], wanted: number) => choices.filter((choice) => choice <= wanted).at(-1) ?? choices[0] ?? wanted;

export function offeredSize(provider: SandboxProviderId, limits: SandboxLimitsValue | null, wanted: SandboxSize): SandboxSize {
  const sizes = fixedSizes(provider, limits);
  if (sizes) {
    const enough = sizes.find((size) => size.cpus >= wanted.cpus && size.memoryGb >= wanted.memoryGb && size.diskGb >= wanted.diskGb);
    const { cpus, memoryGb, diskGb } = enough ?? sizes.at(-1)!;
    return { cpus, memoryGb, diskGb };
  }
  if (!limits || !sizeProblem(limits, wanted, provider)) return { ...wanted };
  const cpus = nearest(cpuChoices(limits), wanted.cpus);
  return {
    cpus,
    memoryGb: nearest(memoryChoices(limits, cpus), wanted.memoryGb),
    diskGb: nearest(diskChoices(limits), wanted.diskGb),
  };
}

export const describeSize = ({ cpus, memoryGb, diskGb }: SandboxSize) =>
  `${cpus} ${cpus === 1 ? "vCPU" : "vCPUs"}, ${memoryGb} GB of memory and ${diskGb} GB of disk`;

export function sizeProblem(limits: SandboxLimitsValue, size: SandboxSize, provider: SandboxProviderId = "e2b") {
  const account = `this ${SANDBOX_PROVIDERS[provider].name} account`;
  const sizes = fixedSizes(provider, limits);
  if (sizes) {
    if (sizes.some(({ cpus, memoryGb, diskGb }) => cpus === size.cpus && memoryGb === size.memoryGb && diskGb === size.diskGb)) return null;
    return `${SANDBOX_PROVIDERS[provider].name} has no sandbox with ${describeSize(size)}. Pick one of: ${sizes.map(describeSize).join("; ")}.`;
  }
  if (!cpuChoices(limits).includes(size.cpus))
    return `${size.cpus} vCPUs is more than ${account} may use. Pick one of ${cpuChoices(limits).join(", ")}.`;
  if (!memoryChoices(limits, size.cpus).includes(size.memoryGb))
    return `${size.memoryGb} GB of memory does not go with ${size.cpus} vCPUs on ${account}. Pick one of ${memoryChoices(limits, size.cpus).join(", ")} GB.`;
  if (!diskChoices(limits).includes(size.diskGb))
    return `${size.diskGb} GB of disk is more than ${account} may use. Pick one of ${diskChoices(limits).join(", ")} GB.`;
  return null;
}
