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
  return {
    sandboxes,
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
