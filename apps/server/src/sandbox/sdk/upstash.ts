import { resolveConfig, upstash as provider } from "@opencoredev/sandbox-sdk/upstash";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import { Box } from "@upstash/box";
import type { SandboxResources, SandboxState } from "./adapter.ts";
import type { SdkDefinition } from "./bridge.ts";
import { SandboxError } from "./errors.ts";

const LABEL = SANDBOX_PROVIDERS.upstash.name;
const SDK_LABEL = "sandbox-sdk";
const AWAKE = new Set(["creating", "idle", "running"]);

function boxState(status: string): SandboxState {
  if (status === "deleted") return "gone";
  return AWAKE.has(status) ? "running" : "paused";
}

const sizeName = ({ cpus }: SandboxResources) => (cpus <= 2 ? "small" : cpus <= 4 ? "medium" : "large");

export const upstash: SdkDefinition = {
  label: LABEL,
  open({ apiKey }) {
    const connection = resolveConfig({ apiKey: apiKey! });
    const sandboxes = provider({ ...connection, public: true });
    const listed = () => Box.list({ ...connection, label: SDK_LABEL });
    return {
      sandboxes,
      size: sizeName,
      sizeOnRestore: true,
      hosts: "names",
      async limits() {
        await listed();
        return SANDBOX_PROVIDERS.upstash.limits;
      },
      async state(id) {
        const box = (await listed()).find((candidate) => candidate.id === id);
        return box ? boxState(box.status) : "gone";
      },
      async deleteSnapshot(snapshotId) {
        if (!snapshotId) throw new SandboxError(`${LABEL}: no snapshot was named.`, { code: "invalid_argument", provider: LABEL });
        await Box.deleteSnapshots({ ...connection, snapshotIds: [snapshotId] });
      },
      list: async () =>
        Promise.all((await listed()).filter(({ status }) => status !== "deleted").map(async ({ id, status }) => {
          const state = boxState(status);
          const metadata = state === "running" ? await sandboxes.connect(id).then(({ labels }) => labels, () => ({})) : {};
          return { ref: id, metadata, state };
        })),
    };
  },
};
