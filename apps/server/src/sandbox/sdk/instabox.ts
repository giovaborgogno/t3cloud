import { instabox as provider, resolveConfig } from "@opencoredev/sandbox-sdk/instabox";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SandboxResources } from "./adapter.ts";
import { sizeWithoutDisk, type OpenSdk } from "./bridge.ts";
import { codeForStatus, SandboxError } from "./errors.ts";

interface Org {
  readonly personal: boolean;
  readonly allowedSpecs?: readonly { readonly vcpus: number; readonly memMiB: number }[];
  readonly limits?: { readonly maxDiskGiB?: number };
}

const { name: LABEL, limits: LARGEST } = SANDBOX_PROVIDERS.instabox;
const LONGEST_COMMAND_MS = 9 * 60_000;
const OPERATION_MS = 15 * 60_000;
const REQUEST_MS = 60_000;
const DISK_AT_CREATE_GB = 20;
const T3OS_TEMPLATE = "t3os";
const SNAPSHOT_POLL_MS = 1_000;
const OPERATION_POLL_MS = 100;
const REFUSALS = new Set<unknown>(["auth", "not_found"]);

interface Snapshot {
  readonly id: string;
  readonly status: string;
  readonly sourceMachineId?: string;
  readonly error?: string;
}

interface Operation {
  readonly id: string;
  readonly machineId: string;
  readonly state: string;
  readonly error?: { readonly code?: string } | null;
}

export function instaboxLimits(orgs: readonly Org[]): SandboxResources {
  const org = orgs.find(({ personal }) => personal) ?? orgs[0];
  const specs = org?.allowedSpecs ?? [];
  if (!specs.length) return LARGEST;
  return {
    cpus: Math.max(...specs.map(({ vcpus }) => vcpus)),
    memoryGb: Math.floor(Math.max(...specs.map(({ memMiB }) => memMiB)) / 1024),
    diskGb: org?.limits?.maxDiskGiB || LARGEST.diskGb,
  };
}

export const instabox: OpenSdk = ({ apiKey }) => {
  const connection = resolveConfig({ apiKey: apiKey! });
  const sandboxes = provider({ ...connection, operationTimeoutMs: OPERATION_MS });
  const request = async <T>(id: string, method: string, path: string, body?: Record<string, string | Record<string, string>>) =>
    (await sandboxes.native(id).request({ method, path, ...(body ? { body } : {}) })) as T;
  const machine = (id: string) => `/v1/machines/${encodeURIComponent(id)}`;
  const failed = (message: string, sandboxId: string) => new SandboxError(`${LABEL}: ${message}`, { code: "provider", provider: LABEL, sandboxId });
  const poll = async <T>(sandboxId: string, everyMs: number, read: () => Promise<T | null>) => {
    for (const deadline = Date.now() + OPERATION_MS; Date.now() < deadline; await Bun.sleep(everyMs)) {
      const answer = await read().catch((error: unknown) => {
        if (REFUSALS.has((error as { code?: unknown }).code)) throw error;
        return null;
      });
      if (answer !== null) return answer;
    }
    throw new SandboxError(`${LABEL} did not finish copying a sandbox's disk in time.`, { code: "timeout", provider: LABEL, sandboxId });
  };
  const t3os = provider({ ...connection, operationTimeoutMs: OPERATION_MS, template: T3OS_TEMPLATE });
  return {
    sandboxes,
    base: (_, system) => (system === "t3os" ? t3os : sandboxes),
    forking: {
      async start(id) {
        const snapshot = await request<Snapshot>(id, "POST", `${machine(id)}/snapshots`, { name: `t3cloud-${crypto.randomUUID()}` });
        const finished = (now: Snapshot) => (now.status === "pending" ? null : now);
        const saved = poll(id, SNAPSHOT_POLL_MS, async () => finished(await request<Snapshot>(id, "GET", `/v1/snapshots/${encodeURIComponent(snapshot.id)}`))).then((now) => {
          if (now.status !== "ready") throw failed(`the snapshot ended ${now.status}: ${now.error ?? "no reason given"}`, id);
        });
        return { id: snapshot.id, saved };
      },
      async untilSaved(id) {
        await poll(id, SNAPSHOT_POLL_MS, async () => {
          const { snapshots } = await request<{ snapshots: readonly Snapshot[] }>(id, "GET", "/v1/snapshots");
          return snapshots.some(({ sourceMachineId, status }) => sourceMachineId === id && status === "pending") ? null : true;
        });
      },
      async fork(id, labels) {
        const { id: operationId, machineId } = await request<Operation>(id, "POST", `${machine(id)}/fork`, { name: `t3cloud-${crypto.randomUUID()}`, metadata: labels });
        try {
          const operation = await poll(machineId, OPERATION_POLL_MS, async () => {
            const now = await request<Operation>(machineId, "GET", `/v1/operations/${encodeURIComponent(operationId)}?wait=20s`);
            return now.state === "succeeded" || now.state === "failed" ? now : null;
          });
          if (operation.state !== "succeeded") throw failed(`the copy ended ${operation.state}: ${operation.error?.code ?? "no reason given"}`, machineId);
          return machineId;
        } catch (error) {
          await sandboxes.destroy(machineId).catch(() => undefined);
          throw error;
        }
      },
    },
    size: sizeWithoutDisk,
    async limits() {
      const response = await fetch(`${connection.baseUrl}/v1/orgs`, {
        headers: { "X-API-Key": connection.apiKey }, signal: AbortSignal.timeout(REQUEST_MS), redirect: "error",
      });
      if (!response.ok)
        throw new SandboxError(`${LABEL} did not say the account's limits (HTTP ${response.status}).`, { code: codeForStatus(response.status), provider: LABEL });
      return instaboxLimits(((await response.json()) as { orgs: readonly Org[] }).orgs);
    },
    async resizeBuilder(id, { diskGb }) {
      if (diskGb <= DISK_AT_CREATE_GB) return;
      await sandboxes.native(id).request({ method: "PATCH", path: `/v1/machines/${encodeURIComponent(id)}`, body: { persistentDiskGiB: diskGb } });
    },
    longestCommandMs: LONGEST_COMMAND_MS,
  };
};
