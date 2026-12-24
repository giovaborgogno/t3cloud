import { resolveConfig, tenki as provider } from "@opencoredev/sandbox-sdk/tenki";
import type { SandboxState } from "./adapter.ts";
import type { OpenSdk } from "./bridge.ts";

const ENDED = new Set(["TERMINATED", "TERMINATING"]);
const WAIT_MS = 15 * 60_000;
const PREVIEW_MS = 24 * 60 * 60_000;
const UNWATCHED_LIFE_MS = 60 * 60_000;
const SMALLEST_EXTENSION_MS = 60_000;

export const tenki: OpenSdk = ({ apiKey }) => {
  const connection = { apiKey: apiKey! };
  const sandboxes = provider({ ...connection, waitTimeoutMs: WAIT_MS, previewTtlMs: PREVIEW_MS });
  let opened: Promise<InstanceType<(typeof import("@tenkicloud/sandbox"))["TenkiSandbox"]>> | null = null;
  const client = () => (opened ??= import("@tenkicloud/sandbox").then(({ TenkiSandbox }) => new TenkiSandbox(resolveConfig(connection))));
  return {
    sandboxes,
    sizeOnRestore: true,
    lifetime: { timeoutMs: UNWATCHED_LIFE_MS },
    async extendLife(id) {
      const session = await (await client()).get(id);
      const missing = Date.now() + UNWATCHED_LIFE_MS - session.timeoutAt.getTime();
      if (missing >= SMALLEST_EXTENSION_MS) await session.extend(missing);
    },
    async state(id): Promise<SandboxState> {
      const { state } = await (await client()).get(id);
      if (ENDED.has(state)) return "gone";
      return state === "RUNNING" ? "running" : "paused";
    },
    deleteSnapshot: async (snapshotId) => (await client()).deleteSnapshot(snapshotId),
  };
};
