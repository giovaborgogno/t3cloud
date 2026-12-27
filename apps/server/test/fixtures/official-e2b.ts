import { createHash } from "node:crypto";
import { CommandExitError, Sandbox, Template } from "e2b";
import type {
  SandboxResources,
  CreateSandbox,
  ExecOptions,
  ExecResult,
  SandboxAccount,
  SandboxEndpoint,
  SandboxProvider,
  SandboxState,
} from "../../src/sandbox/provider.ts";

const SANDBOX_TIMEOUT_MS = 10 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 9 * 60 * 1000;
const MAX_OUTPUT_CHARS = 16 * 1024 * 1024;
const TRAFFIC_HEADER = "e2b-traffic-access-token";

const installGitHubCli = [
  'arch=$(dpkg --print-architecture)',
  'case "$arch" in amd64) sum=698c8d88cc19cc92bfe96bad58d10b2a5b274c52433d6dc57799c81f6139d5fc ;; arm64) sum=33ccd2ad7ce639c927e1cb209e36555b0e1fbb89f7a38239c0568040ec758612 ;; *) exit 1 ;; esac',
  'curl -fsSL --retry 3 "https://github.com/cli/cli/releases/download/v2.100.0/gh_2.100.0_linux_${arch}.deb" -o /tmp/gh.deb',
  'echo "$sum  /tmp/gh.deb" | sha256sum -c -',
  'dpkg -i /tmp/gh.deb',
  'rm /tmp/gh.deb',
  'gh --version',
].join(" && ");

function templateRecipe(t3Version: string) {
  return Template()
    .fromNodeImage("24")
    .aptInstall(["git", "curl", "ca-certificates", "procps", "ripgrep", "sudo"])
    .runCmd(installGitHubCli, { user: "root" })
    .runCmd("echo 'user ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/t3cloud-user && chmod 440 /etc/sudoers.d/t3cloud-user", { user: "root" })
    .npmInstall([`t3@${t3Version}`, "@anthropic-ai/claude-code", "@openai/codex", "opencode-ai"], { g: true })
    .runCmd("mkdir -p /t3cloud && chmod 777 /t3cloud", { user: "root" })
    .runCmd("t3 --version");
}

const LIMITS_TTL_MS = 10 * 60_000;
const IMPOSSIBLE_MEMORY_MB = 1024 * 1024;
const IMPOSSIBLE_DISK_MB = 100 * 1024 * 1024;

async function refusalOf(apiKey: string, size: { cpuCount: number; memoryMB: number; minFreeDiskMb?: number }) {
  try {
    await Template.build(Template().fromBaseImage().runCmd("true"), "t3cloud-limits-probe", { apiKey, ...size } as never);
  } catch (error) {
    return String(error instanceof Error ? error.message : error);
  }
  throw new Error("E2B accepted a template size t3cloud chose to be impossible");
}

export function limitFrom(message: string, pattern: RegExp) {
  const match = pattern.exec(message);
  return match ? Number(match[1]) : null;
}

async function readTeamLimits(apiKey: string): Promise<SandboxResources> {
  const [cpu, memory, disk] = await Promise.all([
    refusalOf(apiKey, { cpuCount: 32, memoryMB: IMPOSSIBLE_MEMORY_MB }),
    refusalOf(apiKey, { cpuCount: 1, memoryMB: IMPOSSIBLE_MEMORY_MB }),
    refusalOf(apiKey, { cpuCount: 1, memoryMB: 512, minFreeDiskMb: IMPOSSIBLE_DISK_MB }),
  ]);
  const cpus = limitFrom(cpu, /CPU count can't be higher than (\d+)/) ?? (/Memory can't be higher/.test(cpu) ? 32 : null);
  const memoryMb = limitFrom(memory, /Memory can't be higher than (\d+) MiB/);
  const diskMb = limitFrom(disk, /free disk can't be higher than (\d+) MiB/);
  if (cpus === null || memoryMb === null || diskMb === null)
    throw new Error(`E2B did not say its limits in a way t3cloud reads: ${[cpu, memory, disk].join(" | ").slice(0, 500)}`);
  return { cpus, memoryGb: Math.floor(memoryMb / 1024), diskGb: Math.floor(diskMb / 1024) };
}

export function templateName(base: string, resources: SandboxResources) {
  return `${base}-r${TEMPLATE_RECIPE_VERSION}-${resources.cpus}cpu-${resources.memoryGb}gb-${resources.diskGb}gbdisk`;
}

const TEMPLATE_RECIPE_VERSION = 4;

export function e2bProvider(options: { domain?: string } = {}): SandboxProvider {
  const domain = options.domain ?? "e2b.app";
  const tokens = new Map<string, string>();
  const templates = new Map<string, Promise<string>>();
  const limits = new Map<string, { value: Promise<SandboxResources>; expires: number }>();
  const opts = (account: SandboxAccount) => ({ apiKey: account.credentials.apiKey! });
  const connect = (account: SandboxAccount, ref: string) =>
    Sandbox.connect(ref, { ...opts(account), timeoutMs: SANDBOX_TIMEOUT_MS });

  return {
    root: () => "/t3cloud",
    inputChars: () => 0,
    limits(account) {
      const key = createHash("sha256").update(account.credentials.apiKey!).digest("hex");
      const known = limits.get(key);
      if (known && known.expires > Date.now()) return known.value;
      const value = readTeamLimits(account.credentials.apiKey!);
      limits.set(key, { value, expires: Date.now() + LIMITS_TTL_MS });
      value.catch(() => limits.delete(key));
      return value;
    },
    prepare(account, base, t3Version, resources, _system, log) {
      const template = templateName(base, resources);
      const key = `${createHash("sha256").update(account.credentials.apiKey!).digest("hex")}:${template}`;
      const known = templates.get(key);
      if (known) return known;
      const ensure = (async () => {
        if (await Template.exists(template, opts(account))) return template;
        log(
          `Building the E2B template ${template} (${resources.cpus} vCPUs, ${resources.memoryGb} GB memory, ${resources.diskGb} GB free disk) in this E2B team. This happens once per size.`,
        );
        await Template.build(templateRecipe(t3Version), template, {
          ...opts(account),
          cpuCount: resources.cpus,
          memoryMB: resources.memoryGb * 1024,
          minFreeDiskMb: resources.diskGb * 1024,
          onBuildLogs: (entry: unknown) => log(String(entry)),
        } as never);
        log(`E2B template ${template} is ready`);
        return template;
      })();
      templates.set(key, ensure);
      ensure.catch(() => templates.delete(key));
      return ensure;
    },
    async create(account, spec: CreateSandbox) {
      const source = spec.source.kind === "template" ? spec.source.name : spec.source.id;
      const sandbox = await Sandbox.create(source, {
        ...opts(account),
        timeoutMs: SANDBOX_TIMEOUT_MS,
        lifecycle: { onTimeout: "pause", autoResume: false },
        metadata: spec.metadata,
        network: {
          allowPublicTraffic: false,
          exposeLocalhostPorts: false,
          ...(spec.network.allowOut
            ? {
                allowOut: [...spec.network.allowOut],
                denyOut: ({ allTraffic }: { allTraffic: string }) => [allTraffic],
              }
            : {}),
        },
      } as never);
      const token = (sandbox as unknown as { trafficAccessToken?: string }).trafficAccessToken;
      if (token) tokens.set(sandbox.sandboxId, token);
      return sandbox.sandboxId;
    },
    async exec(account, ref, command, options: ExecOptions = {}): Promise<ExecResult> {
      const sandbox = await connect(account, ref);
      let stdout = "";
      let stderr = "";
      try {
        const result = await sandbox.commands.run(command, {
          timeoutMs: options.timeoutMs ?? COMMAND_TIMEOUT_MS,
          user: options.root ? "root" : "user",
          retainOutput: false,
          onStdout: (chunk) => {
            if (stdout.length < MAX_OUTPUT_CHARS) stdout += chunk;
            options.onOutput?.(chunk);
          },
          onStderr: (chunk) => {
            if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk;
            options.onOutput?.(chunk);
          },
        });
        return { exitCode: result.exitCode, stdout, stderr };
      } catch (error) {
        if (error instanceof CommandExitError) return { exitCode: error.exitCode, stdout, stderr };
        throw error;
      }
    },
    async spawn(account, ref, command) {
      const sandbox = await connect(account, ref);
      await sandbox.commands.run(command, { background: true });
    },
    async writeFile(account, ref, path, content) {
      const sandbox = await connect(account, ref);
      await sandbox.files.write(path, typeof content === "string" ? content : new Blob([content]));
    },
    async snapshot(account, ref) {
      const info = await Sandbox.createSnapshot(ref, { ...opts(account), mode: "filesystem" } as never);
      return (info as { snapshotId: string }).snapshotId;
    },
    async deleteSnapshot(account, id) {
      await Sandbox.deleteSnapshot(id, opts(account));
    },
    async pause(account, ref) {
      await Sandbox.pause(ref, opts(account));
    },
    async resume(account, ref) {
      await connect(account, ref);
    },
    async kill(account, ref) {
      await Sandbox.kill(ref, opts(account));
      tokens.delete(ref);
    },
    async state(account, ref): Promise<SandboxState> {
      const info = await Sandbox.getInfo(ref, opts(account)).catch((error) => {
        if (String(error).toLowerCase().includes("not found")) return null;
        throw error;
      });
      if (!info) return "gone";
      return info.state === "running" ? "running" : "paused";
    },
    async keepAlive(account, ref) {
      await Sandbox.setTimeout(ref, SANDBOX_TIMEOUT_MS, opts(account));
    },
    async endpoint(account, ref, port): Promise<SandboxEndpoint> {
      let token = tokens.get(ref);
      if (!token) {
        const sandbox = await connect(account, ref);
        token = (sandbox as unknown as { trafficAccessToken?: string }).trafficAccessToken;
        if (token) tokens.set(ref, token);
      }
      const host = `${port}-${ref}.${domain}`;
      return {
        url: `https://${host}`,
        headers: token ? { [TRAFFIC_HEADER]: token } : {},
      };
    },
    async list(account) {
      const paginator = Sandbox.list({ ...opts(account), query: { state: ["running", "paused"] } } as never);
      const out: Awaited<ReturnType<SandboxProvider["list"]>> = [];
      while ((paginator as { hasNext: boolean }).hasNext) {
        const page = (await (paginator as { nextItems(): Promise<unknown[]> }).nextItems()) as Array<{
          sandboxId: string;
          metadata?: Record<string, string>;
          state?: string;
        }>;
        for (const item of page)
          out.push({
            ref: item.sandboxId,
            metadata: item.metadata ?? {},
            state: item.state === "running" ? "running" : "paused",
          });
      }
      return out;
    },
  };
}
