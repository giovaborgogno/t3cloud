import { agent37 as provider } from "@opencoredev/sandbox-sdk/agent37";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SdkDefinition } from "./bridge.ts";

const PREVIEW_MS = 7 * 24 * 60 * 60_000;

export const agent37: SdkDefinition = {
  label: SANDBOX_PROVIDERS.agent37.name,
  open({ apiKey }, pauseAfterMs) {
    const sandboxes = provider({ apiKey: apiKey!, previewTtlMs: PREVIEW_MS });
    return {
      sandboxes,
      sizeOnRestore: true,
      lifetime: { idleTimeoutMs: pauseAfterMs },
      limits: async () => {
        await sandboxes.list({});
        return SANDBOX_PROVIDERS.agent37.limits;
      },
    };
  },
};
