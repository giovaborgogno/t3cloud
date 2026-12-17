import { Sandbox, Template } from "e2b";
import type { SandboxDriver, SandboxEndpoint, SandboxSpec } from "./types.ts";

const SERVER_PORT = 3773;
const SERVER_HOME = "/berth/home";
const RUN_TIMEOUT_MS = 10 * 60 * 1000;

export interface E2bOptions {
  readonly template: string;
  readonly env: Record<string, string>;
}

const serve = (workspace: string, repo?: string) =>
  [
    `mkdir -p ${SERVER_HOME} ${workspace.replace(/\/workspace$/, "")}`,
    '{ [ -z "$GITHUB_TOKEN" ] || git config --global url."https://x-access-token:$GITHUB_TOKEN@github.com/".insteadOf "https://github.com/"; }',
    repo ? `{ [ -d ${workspace}/.git ] || git clone ${repo} ${workspace}; }` : `mkdir -p ${workspace}`,
    `cd ${workspace}`,
    "{ [ -d .git ] || git init -q; }",
    `{ curl -s -o /dev/null --max-time 3 http://127.0.0.1:${SERVER_PORT}/ || { nohup t3 serve --host 0.0.0.0 --port ${SERVER_PORT} --base-dir ${SERVER_HOME} >/berth/server.log 2>&1 & }; }`,
  ].join(" && ");

export async function buildE2bTemplate(
  name: string,
  t3Version: string,
  log: (line: string) => void,
) {
  const template = Template()
    .fromNodeImage("24")
    .aptInstall(["git", "curl", "ca-certificates", "procps", "ripgrep"])
    .npmInstall([`t3@${t3Version}`, "@anthropic-ai/claude-code", "@openai/codex", "opencode-ai"], { g: true })
    .runCmd("mkdir -p /berth && chmod 777 /berth", { user: "root" });
  return Template.build(template, name, {
    cpuCount: 2,
    memoryMB: 4096,
    onBuildLogs: (entry) => log(String(entry)),
  });
}

export function e2bDriver(options: E2bOptions): SandboxDriver {
  const workspaces = new Map<string, string>();
  const workspaceOf = async (handle: string) => {
    const known = workspaces.get(handle);
    if (known) return known;
    const info = await Sandbox.getInfo(handle);
    const workspace = info.metadata?.berthWorkspace ?? "/berth/workspace";
    workspaces.set(handle, workspace);
    return workspace;
  };
  return {
    name: "e2b",
    create: async (spec: SandboxSpec) => {
      const sandbox = await Sandbox.create(options.template, {
        timeoutMs: RUN_TIMEOUT_MS,
        lifecycle: { onTimeout: "pause", autoResume: false },
        metadata: { berth: spec.id, berthWorkspace: spec.workspace },
        envs: options.env,
      });
      workspaces.set(sandbox.sandboxId, spec.workspace);
      await sandbox.commands.run(serve(spec.workspace, spec.repo), { envs: options.env });
      return sandbox.sandboxId;
    },
    start: async (handle) => {
      const sandbox = await Sandbox.connect(handle, { timeoutMs: RUN_TIMEOUT_MS });
      await sandbox.commands.run(serve(await workspaceOf(handle)), { envs: options.env });
    },
    stop: async (handle) => void (await Sandbox.pause(handle)),
    delete: async (handle) => void (await Sandbox.kill(handle)),
    endpoint: async (handle): Promise<SandboxEndpoint> => {
      const host = `${SERVER_PORT}-${handle}.${process.env.E2B_DOMAIN ?? "e2b.app"}`;
      return { http: `https://${host}`, ws: `wss://${host}` };
    },
    issueToken: async (handle) => {
      const sandbox = await Sandbox.connect(handle);
      const result = await sandbox.commands.run(
        `t3 auth session issue --base-dir ${SERVER_HOME} --ttl 30d --token-only 2>/dev/null`,
      );
      return result.stdout.trim();
    },
    isRunning: async (handle) => (await Sandbox.getInfo(handle)).state === "running",
    keepAlive: async (handle) => void (await Sandbox.setTimeout(handle, RUN_TIMEOUT_MS)),
  };
}
