import { instabox as provider } from "@opencoredev/sandbox-sdk/instabox";
import { sizeWithoutDisk, type OpenSdk } from "./bridge.ts";

const LONGEST_COMMAND_MS = 9 * 60_000;
const OPERATION_MS = 15 * 60_000;

export const instabox: OpenSdk = ({ apiKey }) => {
  const sandboxes = provider({ apiKey: apiKey!, operationTimeoutMs: OPERATION_MS });
  return {
    sandboxes,
    size: sizeWithoutDisk,
    longestCommandMs: LONGEST_COMMAND_MS,
  };
};
