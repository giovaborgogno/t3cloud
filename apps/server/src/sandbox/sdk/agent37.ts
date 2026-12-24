import { agent37 as provider } from "@opencoredev/sandbox-sdk/agent37";
import type { OpenSdk } from "./bridge.ts";

const PREVIEW_MS = 7 * 24 * 60 * 60_000;

export const agent37: OpenSdk = ({ apiKey }, pauseAfterMs) => {
  const sandboxes = provider({ apiKey: apiKey!, previewTtlMs: PREVIEW_MS });
  return {
    sandboxes,
    sizeOnRestore: true,
    lifetime: { idleTimeoutMs: pauseAfterMs },
  };
};
