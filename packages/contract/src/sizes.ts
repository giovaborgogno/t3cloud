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

export const DEFAULT_RESOURCES = { cpus: 4, memoryGb: 8, diskGb: 10 } as const;

export const RECOMMENDED_RESOURCES = { cpus: 4, memoryGb: 16, diskGb: 30 } as const;

export function initialResources(limits: SandboxLimitsValue | null, provider: SandboxProviderId = "e2b"): SandboxSize {
  const { startsAt } = SANDBOX_PROVIDERS[provider];
  if (startsAt) return { ...startsAt };
  return offeredSize(provider, limits, limits ? RECOMMENDED_RESOURCES : DEFAULT_RESOURCES);
}

const CPU_STEPS = [1, 2, 4, 8, 16, 32];
const MEMORY_STEPS = [1, 2, 4, 8, 16, 32, 64];
const DISK_STEPS = [5, 10, 20, 25, 30, 50, 100];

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
  const allowed = sizes.filter((size) => size.cpus <= limits.cpus && size.memoryGb <= limits.memoryGb && size.diskGb <= limits.diskGb);
  return allowed.length ? allowed : sizes.slice(0, 1);
}

const sameShape = (a: SandboxSize, b: SandboxSize) => a.cpus === b.cpus && a.memoryGb === b.memoryGb;

export const shapesOf = (sizes: readonly SandboxSize[]) =>
  sizes.filter((size, index) => sizes.findIndex((other) => sameShape(other, size)) === index);

export const disksOf = (sizes: readonly SandboxSize[], shape: SandboxSize) =>
  sizes.filter((size) => sameShape(size, shape)).map(({ diskGb }) => diskGb);

export function withShape(sizes: readonly SandboxSize[], shape: SandboxSize, diskGb: number): SandboxSize {
  const disks = disksOf(sizes, shape);
  return { cpus: shape.cpus, memoryGb: shape.memoryGb, diskGb: disks.find((disk) => disk >= diskGb) ?? disks.at(-1)! };
}

const nearest = (choices: readonly number[], wanted: number) => choices.filter((choice) => choice <= wanted).at(-1) ?? choices[0] ?? wanted;

export function offeredSize(provider: SandboxProviderId, limits: SandboxLimitsValue | null, wanted: SandboxSize): SandboxSize {
  const sizes = fixedSizes(provider, limits);
  if (sizes) {
    const enough = sizes.find((size) => size.cpus >= wanted.cpus && size.memoryGb >= wanted.memoryGb && size.diskGb >= wanted.diskGb);
    if (enough) return { cpus: enough.cpus, memoryGb: enough.memoryGb, diskGb: enough.diskGb };
    const shape = sizes.find((size) => size.cpus >= wanted.cpus && size.memoryGb >= wanted.memoryGb) ?? sizes.at(-1)!;
    return withShape(sizes, shape, wanted.diskGb);
  }
  if (!limits || !sizeProblem(limits, wanted, provider)) return { ...wanted };
  const cpus = nearest(cpuChoices(limits), wanted.cpus);
  return {
    cpus,
    memoryGb: nearest(memoryChoices(limits, cpus), wanted.memoryGb),
    diskGb: nearest(diskChoices(limits), wanted.diskGb),
  };
}

export interface SizeOffer {
  readonly provider: SandboxProviderId;
  readonly limits: SandboxLimitsValue | null;
}

export function movedSize(from: SizeOffer, to: SizeOffer, size: SandboxSize): SandboxSize {
  const untouched = sameSize(size, initialResources(from.limits, from.provider));
  const wanted = untouched ? initialResources(to.limits, to.provider) : size;
  return offeredSize(to.provider, to.limits ?? SANDBOX_PROVIDERS[to.provider].limits, wanted);
}

export const sameSize = (a: SandboxSize, b: SandboxSize) => sameShape(a, b) && a.diskGb === b.diskGb;

const describeCpus = (cpus: number) => `${cpus} ${cpus === 1 ? "vCPU" : "vCPUs"}`;

export const describeShape = ({ cpus, memoryGb }: Omit<SandboxSize, "diskGb">) => `${describeCpus(cpus)} and ${memoryGb} GB of memory`;

export const describeSize = ({ cpus, memoryGb, diskGb }: SandboxSize) =>
  `${describeCpus(cpus)}, ${memoryGb} GB of memory and ${diskGb} GB of disk`;

export function sizeProblem(limits: SandboxLimitsValue, size: SandboxSize, provider: SandboxProviderId = "e2b") {
  const account = `this ${SANDBOX_PROVIDERS[provider].name} account`;
  const sizes = fixedSizes(provider, limits);
  if (sizes) {
    if (sizes.some((offered) => sameSize(offered, size))) return null;
    const { name } = SANDBOX_PROVIDERS[provider];
    const disks = disksOf(sizes, size);
    if (disks.length)
      return `${name} has no ${size.diskGb} GB disk with ${describeShape(size)} for this account. Pick one of ${disks.join(", ")} GB.`;
    const offers = shapesOf(sizes).map((shape) => `${describeShape(shape)} with ${disksOf(sizes, shape).join(", ")} GB of disk`);
    return `${name} has no sandbox with ${describeShape(size)} for this account. Pick one of: ${offers.join("; ")}.`;
  }
  if (!cpuChoices(limits).includes(size.cpus))
    return `${size.cpus} vCPUs is more than ${account} may use. Pick one of ${cpuChoices(limits).join(", ")}.`;
  if (!memoryChoices(limits, size.cpus).includes(size.memoryGb))
    return `${size.memoryGb} GB of memory does not go with ${size.cpus} vCPUs on ${account}. Pick one of ${memoryChoices(limits, size.cpus).join(", ")} GB.`;
  if (!diskChoices(limits).includes(size.diskGb))
    return `${size.diskGb} GB of disk is more than ${account} may use. Pick one of ${diskChoices(limits).join(", ")} GB.`;
  return null;
}
