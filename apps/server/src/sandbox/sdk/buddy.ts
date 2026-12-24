import { buddy as provider } from "@opencoredev/sandbox-sdk/buddy";
import type { OpenSdk } from "./bridge.ts";

export const buddy: OpenSdk = ({ apiKey, workspace }, pauseAfterMs) => {
  const sandboxes = provider({ token: apiKey!, workspace: workspace!, public: true });
  return {
    sandboxes,
    sizeOnRestore: true,
    lifetime: { idleTimeoutMs: pauseAfterMs },
  };
};
