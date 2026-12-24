import { buddy as provider } from "@opencoredev/sandbox-sdk/buddy";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SdkDefinition } from "./bridge.ts";

export const buddy: SdkDefinition = {
  label: SANDBOX_PROVIDERS.buddy.name,
  open({ apiKey, workspace }, pauseAfterMs) {
    const sandboxes = provider({ token: apiKey!, workspace: workspace!, public: true });
    return {
      sandboxes,
      sizeOnRestore: true,
      lifetime: { idleTimeoutMs: pauseAfterMs },
      limits: async () => {
        await sandboxes.list({});
        return SANDBOX_PROVIDERS.buddy.limits;
      },
    };
  },
};
