import { resolveConfig, tenki as provider } from "@opencoredev/sandbox-sdk/tenki";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SandboxState } from "./adapter.ts";
import type { SdkDefinition } from "./bridge.ts";

const ENDED = new Set(["TERMINATED", "TERMINATING"]);
const WAIT_MS = 15 * 60_000;
const PREVIEW_MS = 24 * 60 * 60_000;

export const tenki: SdkDefinition = {
  label: SANDBOX_PROVIDERS.tenki.name,
  open({ apiKey }) {
    const connection = { apiKey: apiKey! };
    const sandboxes = provider({ ...connection, waitTimeoutMs: WAIT_MS, previewTtlMs: PREVIEW_MS });
    let opened: Promise<InstanceType<(typeof import("@tenkicloud/sandbox"))["TenkiSandbox"]>> | null = null;
    const client = () => (opened ??= import("@tenkicloud/sandbox").then(({ TenkiSandbox }) => new TenkiSandbox(resolveConfig(connection))));
    return {
      sandboxes,
      sizeOnRestore: true,
      hosts: "wildcards",
      limits: async () => {
        await sandboxes.list({});
        return SANDBOX_PROVIDERS.tenki.limits;
      },
      async state(id): Promise<SandboxState> {
        const { state } = await (await client()).get(id);
        if (ENDED.has(state)) return "gone";
        return state === "RUNNING" ? "running" : "paused";
      },
      deleteSnapshot: async (snapshotId) => (await client()).deleteSnapshot(snapshotId),
    };
  },
};
