import * as Schema from "effect/Schema";

export const SandboxPlans = ["hobby", "pro", "raised"] as const;
export const SandboxPlan = Schema.Literals(SandboxPlans).annotate({
  description:
    "The E2B plan the organization's key belongs to: hobby (8 vCPUs, 8 GB, 25 GB of free disk), pro (8 vCPUs, 8 GB, 50 GB) or raised (Pro with higher limits that E2B support granted).",
});

export const SandboxLimits = Schema.Struct({
  plan: SandboxPlan,
  cpus: Schema.Int,
  memoryGb: Schema.Int,
  diskGb: Schema.Int,
});

export type SandboxLimitsValue = (typeof SandboxLimits)["Type"];

export const RAISED_CPU_CHOICES = [8, 16, 32] as const;
export const RAISED_MEMORY_CHOICES = [8, 16, 32] as const;

export function limitsFor(plan: (typeof SandboxPlans)[number], raised?: { cpus: number; memoryGb: number }): SandboxLimitsValue {
  if (plan === "hobby") return { plan, cpus: 8, memoryGb: 8, diskGb: 25 };
  if (plan === "pro") return { plan, cpus: 8, memoryGb: 8, diskGb: 50 };
  return { plan, cpus: raised?.cpus ?? 8, memoryGb: raised?.memoryGb ?? 8, diskGb: 50 };
}

const CPU_STEPS = [1, 2, 4, 8, 16, 32];
const MEMORY_STEPS = [1, 2, 4, 8, 16, 32];
const DISK_STEPS = [5, 10, 20, 25, 50];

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
    return `${size.cpus} vCPUs is not offered on this E2B plan. Pick one of ${cpuChoices(limits).join(", ")}.`;
  if (!memoryChoices(limits, size.cpus).includes(size.memoryGb))
    return `${size.memoryGb} GB of memory does not go with ${size.cpus} vCPUs on this E2B plan. Pick one of ${memoryChoices(limits, size.cpus).join(", ")} GB.`;
  if (!diskChoices(limits).includes(size.diskGb))
    return `${size.diskGb} GB of disk is not offered on this E2B plan. Pick one of ${diskChoices(limits).join(", ")} GB.`;
  return null;
}
