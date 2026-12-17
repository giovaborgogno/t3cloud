import { Sandbox, Template } from "e2b";
import type { SandboxDriver, SandboxEndpoint, SandboxSpec } from "./types.ts";

const SERVER_PORT = 3773;
const SERVER_HOME = "/berth/home";
const RUN_TIMEOUT_MS = 10 * 60 * 1000;
const ENV_FILE = "/berth/env";
const SETUP_FILE = "/berth/setup.sh";
const SETUP_LOG = "/berth/setup.log";
const SETUP_TIMEOUT_MS = 30 * 60 * 1000;
const GIT_CREDENTIAL = "/berth/git-credential";
const GIT_CREDENTIAL_SCRIPT = `#!/bin/sh
token="\${GITHUB_TOKEN:-$GH_TOKEN}"
[ "$1" = get ] && [ -n "$token" ] && printf 'username=x-access-token\\npassword=%s\\n' "$token"
exit 0
`;

const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const envFile = (env: Record<string, string>) =>
  Object.entries(env)
    .filter(([name]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    .map(([name, value]) => `export ${name}=${quoted(value)}\n`)
    .join("");

const rootOf = (workspace: string) => workspace.replace(/\/workspace$/, "");

const prepare = (workspace: string, repo?: string | null) =>
  [
    `mkdir -p ${SERVER_HOME} ${rootOf(workspace)}`,
    `chmod +x ${GIT_CREDENTIAL}`,
    `git config --global credential.https://github.com.helper ${GIT_CREDENTIAL}`,
    repo
      ? `{ [ -d ${workspace}/.git ] || GIT_TERMINAL_PROMPT=0 git clone -q ${quoted(repo)} ${workspace}; }`
      : `mkdir -p ${workspace}`,
    `cd ${workspace}`,
    "{ [ -d .git ] || git init -q; }",
  ].join(" && ");

const serve = (workspace: string) =>
  [
    `{ [ ! -f ${ENV_FILE} ] || . ${ENV_FILE}; }`,
    `cd ${workspace}`,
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
    .npmInstall([`t3@${t3Version}`, "@anthropic-ai/claude-code", "@openai/codex", "opencode-ai"], {
      g: true,
    })
    .runCmd("mkdir -p /berth && chmod 777 /berth", { user: "root" })
    .runCmd("t3 --version");
  return Template.build(template, name, {
    cpuCount: 2,
    memoryMB: 4096,
    onBuildLogs: (entry) => log(String(entry)),
  });
}

export async function ensureE2bTemplate(
  name: string,
  t3Version: string,
  log: (line: string) => void,
) {
  if (await Template.exists(name)) return;
  log(`[berth] building E2B template ${name}, only on the first start`);
  await buildE2bTemplate(name, t3Version, () => {});
  log(`[berth] E2B template ${name} ready`);
}

export function e2bDriver(options: { template: string; ready?: Promise<unknown> }): SandboxDriver {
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
      await options.ready;
      const rules = Object.fromEntries(
        Object.entries(spec.rules).map(([host, headers]) => [host, [{ transform: { headers } }]]),
      );
      const sandbox = await Sandbox.create(spec.image?.id ?? options.template, {
        timeoutMs: RUN_TIMEOUT_MS,
        lifecycle: { onTimeout: "pause", autoResume: false },
        metadata: { berth: spec.id, berthWorkspace: spec.workspace },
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
      let image: string | undefined;
      const sourced = `. ${ENV_FILE} && cd ${spec.workspace}`;
      try {
        await sandbox.files.write(ENV_FILE, envFile(spec.env));
        if (spec.image) {
          await sandbox.commands.run(
            `mv ${rootOf(spec.image.workspace)} ${rootOf(spec.workspace)} && mkdir -p ${SERVER_HOME}`,
          );
        } else {
          await sandbox.files.write(GIT_CREDENTIAL, GIT_CREDENTIAL_SCRIPT);
          await sandbox.commands
            .run(`. ${ENV_FILE} && ${prepare(spec.workspace, spec.repo)}`)
            .catch((error) => {
              const output = String(error?.stderr || error?.stdout || "").trim();
              throw new Error(
                `${spec.repo ? `cloning ${spec.repo} failed` : "preparing the workspace failed"}:\n${output || String(error)}`,
              );
            });
          if (spec.setup?.trim()) {
            await sandbox.files.write(SETUP_FILE, spec.setup);
            const failed = await sandbox.commands
              .run(`${sourced} && bash ${SETUP_FILE} >${SETUP_LOG} 2>&1`, {
                timeoutMs: SETUP_TIMEOUT_MS,
              })
              .then(
                () => null,
                (error) => error,
              );
            if (failed) {
              const tail = await sandbox.commands.run(`tail -n 30 ${SETUP_LOG}`).then(
                (result) => result.stdout,
                () => "",
              );
              throw new Error(`setup script failed:\n${tail || String(failed)}`);
            }
          }
          if (spec.capture) {
            await sandbox.commands.run(`rm -f ${ENV_FILE}`);
            image = (await sandbox.createSnapshot({ mode: "filesystem" } as any)).snapshotId;
            await sandbox.files.write(ENV_FILE, envFile(spec.env));
          }
        }
        await sandbox.commands.run(serve(spec.workspace));
      } catch (error) {
        await Sandbox.kill(sandbox.sandboxId).catch(() => undefined);
        if (image) await Sandbox.deleteSnapshot(image).catch(() => undefined);
        throw error;
      }
      return { handle: sandbox.sandboxId, image };
    },
    start: async (handle) => {
      const sandbox = await Sandbox.connect(handle, { timeoutMs: RUN_TIMEOUT_MS });
      await sandbox.commands.run(serve(await workspaceOf(handle)));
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
    forgetImage: async (id) => void (await Sandbox.deleteSnapshot(id)),
  };
}
