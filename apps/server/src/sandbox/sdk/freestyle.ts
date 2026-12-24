import { freestyle as provider } from "@opencoredev/sandbox-sdk/freestyle";
import { sameSize } from "@t3cloud/contract";
import type { SandboxResources } from "./adapter.ts";
import type { OpenSdk } from "./bridge.ts";

interface Base {
  readonly snapshotId: string;
  readonly size: SandboxResources;
}

const BASES: readonly Base[] = [
  { snapshotId: "freestyle/ubuntu-sm", size: { cpus: 2, memoryGb: 4, diskGb: 16 } },
  { snapshotId: "freestyle/ubuntu", size: { cpus: 4, memoryGb: 8, diskGb: 32 } },
  { snapshotId: "freestyle/ubuntu-lg", size: { cpus: 8, memoryGb: 16, diskGb: 64 } },
  { snapshotId: "freestyle/ubuntu-xl", size: { cpus: 16, memoryGb: 32, diskGb: 128 } },
  { snapshotId: "freestyle/ubuntu-2xl", size: { cpus: 32, memoryGb: 64, diskGb: 128 } },
];
const SLEEPING = new Set(["pausing", "paused", "stopped"]);
const REQUEST_MS = 5 * 60_000;

const baseFor = ({ cpus }: SandboxResources) => BASES.find(({ size }) => size.cpus === cpus) ?? BASES[1]!;

export const freestyle: OpenSdk = ({ apiKey }, pauseAfterMs) => {
  const options = { apiKey: apiKey!, requestTimeoutMs: REQUEST_MS };
  const sandboxes = provider(options);
  const { api } = sandboxes;
  return {
    sandboxes,
    base: (resources) => provider({ ...options, snapshotId: baseFor(resources).snapshotId }),
    size: () => undefined,
    async resizeBuilder(vmIdOrSlug, resources) {
      if (sameSize(baseFor(resources).size, resources)) return;
      await api.request("POST", "/v5/vms/{vmIdOrSlug}/resize", {
        params: { vmIdOrSlug }, body: { cpu: resources.cpus, memory: resources.memoryGb * 1024, storage: resources.diskGb * 1024 },
      });
    },
    lifetime: { idleTimeoutMs: pauseAfterMs },
    async state(vmIdOrSlug) {
      const { state } = await api.request<{ state: string }>("GET", "/v5/vms/{vmIdOrSlug}", { params: { vmIdOrSlug } });
      return SLEEPING.has(state) ? "paused" : "running";
    },
    deleteSnapshot: (snapshotIdOrSlug) =>
      api.request("DELETE", "/v5/snapshots/{snapshotIdOrSlug}", { params: { snapshotIdOrSlug } }),
  };
};
