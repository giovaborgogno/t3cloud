import { styne as provider } from "@opencoredev/sandbox-sdk/styne";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SdkDefinition } from "./bridge.ts";

const LONGEST_LIFE_MS = 24 * 60 * 60_000;

export const styne: SdkDefinition = {
  label: SANDBOX_PROVIDERS.styne.name,
  open({ apiKey }, pauseAfterMs) {
    const sandboxes = provider({ apiKey: apiKey! });
    return {
      sandboxes,
      lifetime: { idleTimeoutMs: pauseAfterMs, timeoutMs: LONGEST_LIFE_MS },
      extendLife: (id) =>
        sandboxes.api.request("POST", "/sandboxes/{id}/connect", { params: { id }, body: { timeout: LONGEST_LIFE_MS / 1000 } }),
      limits: async () => {
        await sandboxes.list({});
        return SANDBOX_PROVIDERS.styne.limits;
      },
    };
  },
};
