import { local } from "@opencoredev/sandbox-sdk/local";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import { sizeWithoutDisk, type SdkDefinition } from "./bridge.ts";
import type { SandboxState } from "./adapter.ts";

const BASE_IMAGE = "node:24";
const DISK_GB = 100;

type Docker = ReturnType<ReturnType<typeof local>["native"]>["client"];

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;

export const docker: SdkDefinition = {
  label: SANDBOX_PROVIDERS.docker.name,
  open() {
    const sandboxes = local({ image: BASE_IMAGE });
    const client: Docker = sandboxes.native("").client;
    const status = async (id: string) =>
      String(field(field(await client.call("GET", `/containers/${encodeURIComponent(id)}/json`), "State"), "Status"));
    return {
      sandboxes,
      size: sizeWithoutDisk,
      sizeOnRestore: true,
      async limits() {
        const info = await client.call("GET", "/info");
        return {
          cpus: Number(field(info, "NCPU")),
          memoryGb: Math.max(1, Math.round(Number(field(info, "MemTotal")) / 1024 ** 3)),
          diskGb: DISK_GB,
        };
      },
      state: async (id): Promise<SandboxState> => ((await status(id)) === "running" ? "running" : "paused"),
      async resume(id) {
        if ((await status(id)) === "paused") await sandboxes.resume!(id);
        else await client.call("POST", `/containers/${encodeURIComponent(id)}/start`);
      },
      deleteSnapshot: (snapshotId) => client.call("DELETE", `/images/${encodeURIComponent(snapshotId)}`),
    };
  },
};
