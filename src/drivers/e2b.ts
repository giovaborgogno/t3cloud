import { Sandbox, Secret, Template } from "e2b";
import type { SandboxDriver, SandboxEndpoint, SandboxSpec } from "./types.ts";

const SERVER_PORT = 3773;
const SERVER_HOME = "/berth/home";
const RUN_TIMEOUT_MS = 10 * 60 * 1000;

export interface E2bOptions {
  readonly template: string;
  readonly env: Record<string, string>;
}

const ENV_FILE = "/berth/env";
const SETUP_FILE = "/berth/setup.sh";
const SETUP_LOG = "/berth/setup.log";
const SETUP_TIMEOUT_MS = 30 * 60 * 1000;

const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const envFile = (env: Record<string, string>) =>
  Object.entries(env)
    .filter(([name]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    .map(([name, value]) => `export ${name}=${quoted(value)}\n`)
    .join("");

const serve = (workspace: string, repo?: string) =>
  [
    `{ [ ! -f ${ENV_FILE} ] || . ${ENV_FILE}; }`,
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
      const secrets = spec.secrets ?? [];
      const env = {
        ...spec.env,
        ...Object.fromEntries(secrets.map((secret) => [secret.env, secret.placeholder])),
      };
      const rules: Record<string, Array<{ transform: { headers: Record<string, string> } }>> = {};
      for (const secret of secrets)
        (rules[secret.host] ??= []).push({
          transform: { headers: { [secret.header]: `${secret.prefix}${secret.placeholder}` } },
        });
      const sandbox = await Sandbox.create(spec.image?.id ?? options.template, {
        timeoutMs: RUN_TIMEOUT_MS,
        lifecycle: { onTimeout: "pause", autoResume: false },
        metadata: { berth: spec.id, berthWorkspace: spec.workspace },
        envs: { ...options.env, ...env },
        network: {
          rules,
          ...(spec.allow
            ? {
                allowOut: [...new Set([...spec.allow, ...Object.keys(rules)])],
                denyOut: ({ allTraffic }: { allTraffic: string }) => [allTraffic],
              }
            : {}),
        },
      } as any);
      workspaces.set(sandbox.sandboxId, spec.workspace);
      const root = (workspace: string) => workspace.replace(/\/workspace$/, "");
      let image: string | undefined;
      try {
        await sandbox.files.write(ENV_FILE, envFile(env));
        const prepared = serve(spec.workspace, spec.repo).split(" && ");
        const start = prepared.pop()!;
        if (spec.image) {
          await sandbox.commands.run(`mv ${root(spec.image.workspace)} ${root(spec.workspace)}`);
        } else {
          await sandbox.commands.run(prepared.join(" && "), { envs: options.env });
          if (spec.setup?.trim()) {
            await sandbox.files.write(SETUP_FILE, spec.setup);
            const setup = await sandbox.commands
              .run(`. ${ENV_FILE} && cd ${spec.workspace} && bash ${SETUP_FILE} >${SETUP_LOG} 2>&1`, {
                envs: options.env,
                timeoutMs: SETUP_TIMEOUT_MS,
              })
              .then(
                () => null,
                (error) => error,
              );
            if (setup) {
              const tail = await sandbox.commands.run(`tail -n 20 ${SETUP_LOG}`).then(
                (result) => result.stdout,
                () => "",
              );
              throw new Error(`setup script failed:\n${tail || String(setup)}`);
            }
          }
          if (spec.capture)
            image = (await sandbox.createSnapshot({ mode: "filesystem" } as any)).snapshotId;
        }
        await sandbox.commands.run(`. ${ENV_FILE} && cd ${spec.workspace} && ${start}`, {
          envs: options.env,
        });
      } catch (error) {
        await Sandbox.kill(sandbox.sandboxId).catch(() => undefined);
        if (image) await Sandbox.deleteSnapshot(image).catch(() => undefined);
        throw error;
      }
      return { handle: sandbox.sandboxId, image };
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
    storeSecret: async (name, value) => {
      const secret = await Secret.create(name, value, { randomizedPlaceholder: true });
      if (!secret.placeholder) throw new Error("E2B returned no placeholder for the secret");
      return { id: secret.secretId, placeholder: secret.placeholder };
    },
    forgetSecret: async (id) => void (await (Secret as any).destroy(id)),
    forgetImage: async (id) => void (await Sandbox.deleteSnapshot(id)),
  };
}
