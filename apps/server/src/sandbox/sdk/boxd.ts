import { boxd as provider, resolveConfig } from "@opencoredev/sandbox-sdk/boxd";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SandboxState } from "./adapter.ts";
import type { SdkDefinition } from "./bridge.ts";

const REQUEST_MS = 10 * 60_000;
const AWAKE = new Set(["pending", "starting", "running", "migrating"]);

export const boxd: SdkDefinition = {
  label: SANDBOX_PROVIDERS.boxd.name,
  open({ apiKey }, pauseAfterMs) {
    const connection = { apiKey: apiKey! };
    const sandboxes = provider({ ...connection, requestTimeoutMs: REQUEST_MS });
    let opened: Promise<InstanceType<(typeof import("@boxd-sh/sdk"))["Boxd"]>> | null = null;
    const client = () => (opened ??= import("@boxd-sh/sdk").then(({ Boxd }) => new Boxd(resolveConfig(connection))));
    return {
      sandboxes,
      hosts: "wildcards",
      lifetime: { idleTimeoutMs: pauseAfterMs },
      limits: async () => {
        await (await client()).account.get();
        return SANDBOX_PROVIDERS.boxd.limits;
      },
      async state(id): Promise<SandboxState> {
        const { status } = await (await client()).machines.get(id);
        if (status === "destroyed") return "gone";
        return AWAKE.has(status) ? "running" : "paused";
      },
      deleteSnapshot: async (name) => (await client()).snapshots.delete(name),
    };
  },
};
