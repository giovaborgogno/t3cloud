import { maritime as provider } from "@opencoredev/sandbox-sdk/maritime";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SdkDefinition } from "./bridge.ts";

const LONGEST_LIFE_MS = 24 * 60 * 60_000;

export const maritime: SdkDefinition = {
  label: SANDBOX_PROVIDERS.maritime.name,
  open({ apiKey }, pauseAfterMs) {
    const sandboxes = provider({ apiKey: apiKey! });
    return {
      sandboxes,
      sizeOnRestore: true,
      lifetime: { idleTimeoutMs: pauseAfterMs, timeoutMs: LONGEST_LIFE_MS },
      extendLife: (id) =>
        sandboxes.api.request("POST", "/api/sandboxes/ephemeral/{id}", {
          plane: "api", params: { id }, body: { timeLimitMinutes: LONGEST_LIFE_MS / 60_000 },
        }),
      limits: async () => {
        await sandboxes.list({});
        return SANDBOX_PROVIDERS.maritime.limits;
      },
    };
  },
};
