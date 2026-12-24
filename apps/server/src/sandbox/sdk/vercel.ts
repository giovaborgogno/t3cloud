import { vercel as provider } from "@opencoredev/sandbox-sdk/vercel";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SandboxState } from "./adapter.ts";
import { sizeWithoutDisk, type SdkDefinition } from "./bridge.ts";

const AWAKE = new Set(["pending", "running"]);

export const vercel: SdkDefinition = {
  label: SANDBOX_PROVIDERS.vercel.name,
  open({ apiKey, teamId, projectId }, pauseAfterMs) {
    const connection = { token: apiKey!, teamId: teamId!, projectId: projectId! };
    const options = { ...connection, persistent: true, snapshotExpiresInMs: 0 } as const;
    const sandboxes = provider(options);
    const threads = provider({ ...options, deleteOrphanSnapshots: true });
    const vendor = () => import("@vercel/sandbox");
    const get = async (name: string) => (await vendor()).Sandbox.get({ ...connection, name, resume: false });
    return {
      sandboxes: {
        ...sandboxes,
        async destroy(id) {
          const { tags } = await get(id);
          await (tags?.t3cloud === "thread" ? threads : sandboxes).destroy(id);
        },
      },
      size: sizeWithoutDisk,
      sizeOnRestore: true,
      hosts: "wildcards",
      lifetime: { timeoutMs: pauseAfterMs },
      limits: async () => {
        await sandboxes.list({});
        return SANDBOX_PROVIDERS.vercel.limits;
      },
      state: async (id): Promise<SandboxState> => (AWAKE.has((await get(id)).status) ? "running" : "paused"),
      async keepRunning(id) {
        const box = await get(id);
        const left = (box.expiresAt?.getTime() ?? 0) - Date.now();
        if (left < pauseAfterMs) await box.extendTimeout(Math.ceil(pauseAfterMs - Math.max(0, left)));
      },
      async deleteSnapshot(snapshotId) {
        const { Snapshot } = await vendor();
        await (await Snapshot.get({ ...connection, snapshotId })).delete();
      },
    };
  },
};
