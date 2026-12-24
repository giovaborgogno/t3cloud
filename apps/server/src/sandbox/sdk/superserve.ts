import { superserve as provider } from "@opencoredev/sandbox-sdk/superserve";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { SdkDefinition } from "./bridge.ts";
import { SandboxError } from "./errors.ts";
import { asRoot, asSandboxUser, PREPARE_BASE } from "./user.ts";

interface Template {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly error_message?: string | null;
}

const LABEL = SANDBOX_PROVIDERS.superserve.name;
const BUILD_MS = 60 * 60_000;
const BUILD_POLL_MS = 3_000;

async function followLogs(api: ReturnType<typeof provider>["api"], templateId: string, onLine: (line: string) => void) {
  const [build] = await api.request<readonly { id: string }[]>("GET", "/templates/{templateId}/builds", { params: { templateId } });
  if (!build) return;
  const response = await api.fetch("GET", "/templates/{templateId}/builds/{buildId}/logs", {
    params: { templateId, buildId: build.id }, timeoutMs: BUILD_MS,
  });
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of response.body!) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const event = JSON.parse(line.slice(5)) as { text?: string; finished?: boolean };
      for (const text of (event.text ?? "").split("\n")) if (text.trim()) onLine(text);
      if (event.finished) return void (await response.body?.cancel().catch(() => undefined));
    }
  }
}

export const superserve: SdkDefinition = {
  label: LABEL,
  open({ apiKey }, pauseAfterMs) {
    const options = { apiKey: apiKey!, installPython: true, autoPauseMs: pauseAfterMs };
    const sandboxes = provider(options);
    const { api } = sandboxes;
    const template = (templateId: string) => api.request<Template>("GET", "/templates/{templateId}", { params: { templateId } });
    const named = async (name: string) => (await api.request<readonly Template[]>("GET", "/templates")).find((candidate) => candidate.name === name);
    return {
      sandboxes,
      hosts: "wildcards",
      limits: async () => {
        await api.request("GET", "/templates");
        return SANDBOX_PROVIDERS.superserve.limits;
      },
      images: {
        has: async (name) => (await named(name))?.status === "ready",
        sandboxesFrom: (name) => provider({ ...options, template: name }),
        async build(image, onLog) {
          const { cpus, memoryGb, diskGb } = image.resources;
          const broken = await named(image.name);
          if (broken) await api.request("DELETE", "/templates/{templateId}", { params: { templateId: broken.id } });
          const steps = [
            { run: asRoot(PREPARE_BASE) },
            ...image.steps.map(({ command, root }) => ({ run: root ? asRoot(command) : asSandboxUser(command) })),
          ];
          const { id } = await api.request<Template>("POST", "/templates", {
            body: { name: image.name, vcpu: cpus, memory_mib: memoryGb * 1024, disk_mib: diskGb * 1024, build_spec: { from: image.from, steps } },
          });
          const tail: string[] = [];
          const following = followLogs(api, id, (line) => {
            onLog(line);
            tail.push(line);
            if (tail.length > 20) tail.shift();
          }).catch(() => undefined);
          const deadline = Date.now() + BUILD_MS;
          for (;;) {
            const { status, error_message: reason } = await template(id);
            if (status === "ready") return;
            if (status === "failed" || Date.now() > deadline) {
              await Promise.race([following, Bun.sleep(BUILD_POLL_MS)]);
              throw new SandboxError(`${LABEL}: the sandbox image did not build: ${reason ?? status}\n${tail.join("\n")}`, { code: "provider", provider: LABEL });
            }
            await Bun.sleep(BUILD_POLL_MS);
          }
        },
      },
      async state(sandboxId) {
        const { status } = await api.request<{ status: string }>("GET", "/sandboxes/{sandboxId}", { params: { sandboxId } });
        if (status === "deleted" || status === "failed") return "gone";
        return status === "active" ? "running" : "paused";
      },
      keepRunning: (sandboxId) =>
        api.request("PATCH", "/sandboxes/{sandboxId}", { params: { sandboxId }, body: { timeout_seconds: Math.ceil(pauseAfterMs / 1000) } }),
      deleteSnapshot: (snapshotId) => api.request("DELETE", "/snapshots/{snapshotId}", { params: { snapshotId } }),
    };
  },
};
