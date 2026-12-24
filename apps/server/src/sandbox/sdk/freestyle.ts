import { freestyle as provider } from "@opencoredev/sandbox-sdk/freestyle";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SdkDefinition } from "./bridge.ts";

const BASES: Readonly<Record<number, string>> = {
  2: "freestyle/ubuntu-sm",
  4: "freestyle/ubuntu",
  8: "freestyle/ubuntu-lg",
  16: "freestyle/ubuntu-xl",
  32: "freestyle/ubuntu-2xl",
};
const SLEEPING = new Set(["pausing", "paused", "stopped"]);
const REQUEST_MS = 5 * 60_000;

export const freestyle: SdkDefinition = {
  label: SANDBOX_PROVIDERS.freestyle.name,
  open({ apiKey }, pauseAfterMs) {
    const options = { apiKey: apiKey!, requestTimeoutMs: REQUEST_MS };
    const sandboxes = provider(options);
    const { api } = sandboxes;
    return {
      sandboxes,
      base: ({ cpus }) => provider({ ...options, snapshotId: BASES[cpus] ?? "freestyle/ubuntu" }),
      size: () => undefined,
      lifetime: { idleTimeoutMs: pauseAfterMs },
      limits: async () => {
        await api.request("GET", "/v5/vms", { query: { limit: 1 } });
        return SANDBOX_PROVIDERS.freestyle.limits;
      },
      async state(vmIdOrSlug) {
        const { state } = await api.request<{ state: string }>("GET", "/v5/vms/{vmIdOrSlug}", { params: { vmIdOrSlug } });
        return SLEEPING.has(state) ? "paused" : "running";
      },
      deleteSnapshot: (snapshotIdOrSlug) =>
        api.request("DELETE", "/v5/snapshots/{snapshotIdOrSlug}", { params: { snapshotIdOrSlug } }),
    };
  },
};
