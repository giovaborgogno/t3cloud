import { vercel as provider } from "@opencoredev/sandbox-sdk/vercel";
import type { SandboxState } from "./adapter.ts";
import { sizeWithoutDisk, type OpenSdk } from "./bridge.ts";

const AWAKE = new Set(["pending", "running"]);

export const vercel: OpenSdk = ({ apiKey, teamId, projectId }, pauseAfterMs) => {
  const connection = { token: apiKey!, teamId: teamId!, projectId: projectId! };
  const sandboxes = provider({ ...connection, persistent: true, snapshotExpiresInMs: 0 });
  const vendor = () => import("@vercel/sandbox");
  const get = async (name: string) => (await vendor()).Sandbox.get({ ...connection, name, resume: false });
  const deleteSnapshot = async (snapshotId: string) => {
    const { Snapshot } = await vendor();
    await (await Snapshot.get({ ...connection, snapshotId })).delete();
  };
  const deleteSleepSnapshots = async (box: Awaited<ReturnType<typeof get>>) => {
    const { APIError } = await vendor();
    const saved: string[] = [];
    for await (const { id, status } of await box.listSnapshots()) if (status === "created") saved.push(id);
    await Promise.all(saved.map((id) => deleteSnapshot(id).catch((error: unknown) => {
      if (!(error instanceof APIError && error.response.status === 404)) throw error;
    })));
  };
  return {
    sandboxes: {
      ...sandboxes,
      async destroy(id) {
        const box = await get(id);
        if (box.tags?.t3cloud === "thread") await deleteSleepSnapshots(box);
        await sandboxes.destroy(id);
      },
    },
    size: sizeWithoutDisk,
    sizeOnRestore: true,
    lifetime: { timeoutMs: pauseAfterMs },
    state: async (id): Promise<SandboxState> => (AWAKE.has((await get(id)).status) ? "running" : "paused"),
    async keepRunning(id) {
      const box = await get(id);
      const left = (box.expiresAt?.getTime() ?? 0) - Date.now();
      if (left < pauseAfterMs) await box.extendTimeout(Math.ceil(pauseAfterMs - Math.max(0, left)));
    },
    deleteSnapshot,
  };
};
