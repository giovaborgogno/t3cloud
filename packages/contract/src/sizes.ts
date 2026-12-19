import * as Schema from "effect/Schema";

export const SandboxLimits = Schema.Struct({
  cpus: Schema.Int,
  memoryGb: Schema.Int,
  diskGb: Schema.Int,
}).annotate({
  description: "The largest sandbox the organization's E2B team may run, as E2B reports it for the team's key.",
});

export type SandboxLimitsValue = (typeof SandboxLimits)["Type"];

export const FALLBACK_LIMITS: SandboxLimitsValue = { cpus: 8, memoryGb: 8, diskGb: 25 };

export const DEFAULT_RESOURCES = { cpus: 4, memoryGb: 8, diskGb: 10 } as const;

export function initialResources(limits: SandboxLimitsValue | null) {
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

export function sizeProblem(limits: SandboxLimitsValue, size: { cpus: number; memoryGb: number; diskGb: number }) {
  if (!cpuChoices(limits).includes(size.cpus))
    return `${size.cpus} vCPUs is more than this E2B team may use. Pick one of ${cpuChoices(limits).join(", ")}.`;
  if (!memoryChoices(limits, size.cpus).includes(size.memoryGb))
    return `${size.memoryGb} GB of memory does not go with ${size.cpus} vCPUs on this E2B team. Pick one of ${memoryChoices(limits, size.cpus).join(", ")} GB.`;
  if (!diskChoices(limits).includes(size.diskGb))
    return `${size.diskGb} GB of disk is more than this E2B team may use. Pick one of ${diskChoices(limits).join(", ")} GB.`;
  return null;
}
