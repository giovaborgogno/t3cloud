import { daytona as provider } from "@opencoredev/sandbox-sdk/daytona";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SandboxResources } from "./adapter.ts";
import type { SdkDefinition } from "./bridge.ts";

interface RegionUsage {
  readonly sandboxClass: string;
  readonly totalCpuQuota: number;
  readonly totalMemoryQuota: number;
  readonly totalDiskQuota: number;
  readonly maxCpuPerSandbox: number | null;
  readonly maxMemoryPerSandbox: number | null;
  readonly maxDiskPerSandbox: number | null;
}

const DEFAULT_LIMITS: SandboxResources = SANDBOX_PROVIDERS.daytona.limits;
const BASE_DOCKERFILE = "node:24\nRUN mkdir -p /workspace";
const CREATE_MS = 10 * 60_000;
const SNAPSHOT_MS = 15 * 60_000;

export function daytonaLimits(regions: readonly RegionUsage[]): SandboxResources {
  const region = regions.find((candidate) => candidate.sandboxClass === "container" && candidate.totalCpuQuota > 0);
  if (!region) return DEFAULT_LIMITS;
  return {
    cpus: Math.min(region.totalCpuQuota, region.maxCpuPerSandbox ?? DEFAULT_LIMITS.cpus),
    memoryGb: Math.min(region.totalMemoryQuota, region.maxMemoryPerSandbox ?? DEFAULT_LIMITS.memoryGb),
    diskGb: Math.min(region.totalDiskQuota, region.maxDiskPerSandbox ?? DEFAULT_LIMITS.diskGb),
  };
}

export const daytona: SdkDefinition = {
  label: SANDBOX_PROVIDERS.daytona.name,
  open({ apiKey }, pauseAfterMs) {
    const options = { apiKey: apiKey!, createTimeoutMs: CREATE_MS, snapshotTimeoutMs: SNAPSHOT_MS };
    const sandboxes = provider(options);
    const bases = provider({ ...options, image: BASE_DOCKERFILE });
    const { api } = sandboxes;
    return {
      sandboxes,
      base: () => bases,
      hosts: "names",
      lifetime: { idleTimeoutMs: pauseAfterMs },
      previewHeaders: { "X-Daytona-Skip-Preview-Warning": "true" },
      async limits() {
        const { organizationId } = await api.request<{ organizationId: string }>("GET", "/api-keys/current");
        const usage = await api
          .request<{ regionUsage: readonly RegionUsage[] }>("GET", "/organizations/{organizationId}/usage", { params: { organizationId } })
          .catch(() => ({ regionUsage: [] }));
        return daytonaLimits(usage.regionUsage);
      },
      pause: (sandboxId) => settle(api, sandboxId, "stop", "stopped"),
      resume: (sandboxId) => settle(api, sandboxId, "start", "started"),
      deleteSnapshot: async (name) => {
        const { id } = await api.request<{ id: string }>("GET", "/snapshots/{name}", { params: { name } });
        await api.request("DELETE", "/snapshots/{id}", { params: { id } });
      },
    };
  },
};

const SETTLE_MS = 5 * 60_000;

async function settle(api: ReturnType<typeof provider>["api"], sandboxId: string, action: "start" | "stop", wanted: string) {
  await api.request("POST", `/sandbox/{sandboxId}/${action}`, { params: { sandboxId } });
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const { state, errorReason } = await api.request<{ state: string; errorReason?: string }>("GET", "/sandbox/{sandboxId}", { params: { sandboxId } });
    if (state === wanted) return;
    if (state === "error" || state === "build_failed" || Date.now() > deadline)
      throw new Error(`The sandbox did not ${action}: ${errorReason ?? state}`);
    await Bun.sleep(1000);
  }
}
