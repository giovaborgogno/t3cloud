import { agent37 as provider } from "@opencoredev/sandbox-sdk/agent37";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { OpenSdk } from "./bridge.ts";
import { SandboxError } from "./errors.ts";

interface Resources {
  readonly cpu: number;
  readonly memory: number;
  readonly disk: number;
}

const { name: LABEL, limits: LARGEST } = SANDBOX_PROVIDERS.agent37;
const PREVIEW_MS = 7 * 24 * 60 * 60_000;
const SETTLE_MS = 20 * 60_000;
const POLL_MS = 2_000;
const LARGEST_AT_CREATE = { cpus: 4, memoryGb: 32 };

export const agent37: OpenSdk = ({ apiKey }, pauseAfterMs) => {
  const options = { apiKey: apiKey!, previewTtlMs: PREVIEW_MS, type: "vm" as const };
  const sandboxes = provider(options);
  const patient = provider({ ...options, requestTimeoutMs: SETTLE_MS });
  const { api } = sandboxes;

  const settled = async (what: string, path: string, params: Record<string, string>, wanted: string) => {
    const deadline = Date.now() + SETTLE_MS;
    for (;;) {
      const { status } = await api.request<{ status: string }>("GET", path, { params });
      if (status === wanted) return;
      if (status === "failed" || Date.now() > deadline)
        throw new SandboxError(`${LABEL}: ${what} did not finish: it is ${status}.`, { code: "provider", provider: LABEL });
      await Bun.sleep(POLL_MS);
    }
  };

  const deleteSnapshot = (name: string) => api.request("DELETE", "/templates/{name}", { params: { name } });

  return {
    sandboxes: {
      ...sandboxes,
      create: ({ from, ...input }) => (from === undefined ? sandboxes : provider({ ...options, template: from })).create(input),
      async snapshot(id) {
        const name = `t3cloud-${crypto.randomUUID()}`;
        await api.request("POST", "/instances/{id}/snapshot", { params: { id }, body: { name } });
        try {
          await settled("the snapshot", "/templates/{name}", { name }, "ready");
        } catch (error) {
          await deleteSnapshot(name).catch(() => undefined);
          throw error;
        }
        return { id: name };
      },
    },
    async limits() {
      const { memory_limit_gb } = await api.request<{ memory_limit_gb: number }>("GET", "/billing");
      return { ...LARGEST, memoryGb: Math.min(LARGEST.memoryGb, memory_limit_gb) };
    },
    size: ({ cpus, memoryGb }) => ({
      cpu: Math.min(cpus, LARGEST_AT_CREATE.cpus), memoryMb: Math.min(memoryGb, LARGEST_AT_CREATE.memoryGb) * 1024,
    }),
    async resizeBuilder(id, { cpus, memoryGb, diskGb }) {
      const { resources } = await api.request<{ resources: Resources }>("GET", "/instances/{id}", { params: { id } });
      if (resources.cpu === cpus && resources.memory === memoryGb && resources.disk === diskGb) return;
      await patient.api.request("POST", "/instances/{id}/resize", { params: { id }, body: { cpu: cpus, memory: memoryGb, disk: diskGb } });
      await settled("the resize", "/instances/{id}", { id }, "running");
    },
    pause: (id) => patient.pause!(id),
    resume: (id) => patient.resume!(id),
    lifetime: { idleTimeoutMs: pauseAfterMs },
    deleteSnapshot,
  };
};
