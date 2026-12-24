import { instabox as provider } from "@opencoredev/sandbox-sdk/instabox";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import { sizeWithoutDisk, type SdkDefinition } from "./bridge.ts";

const LONGEST_COMMAND_MS = 9 * 60_000;
const OPERATION_MS = 15 * 60_000;

export const instabox: SdkDefinition = {
  label: SANDBOX_PROVIDERS.instabox.name,
  open({ apiKey }) {
    const sandboxes = provider({ apiKey: apiKey!, operationTimeoutMs: OPERATION_MS });
    return {
      sandboxes,
      size: sizeWithoutDisk,
      longestCommandMs: LONGEST_COMMAND_MS,
      limits: async () => {
        await sandboxes.list({});
        return SANDBOX_PROVIDERS.instabox.limits;
      },
    };
  },
};
