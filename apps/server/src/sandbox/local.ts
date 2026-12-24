import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { FALLBACK_LIMITS } from "@t3cloud/contract";
import type {
  CreateSandbox,
  ExecOptions,
  ExecResult,
  SandboxEndpoint,
  SandboxProvider,
  SandboxState,
} from "./provider.ts";

const T3_DOWNLOADS = join(homedir(), ".cache", "t3cloud", "t3-runtime");

interface LocalSandbox {
  readonly ref: string;
  readonly port: number;
  readonly metadata: Record<string, string>;
  state: SandboxState;
  readonly processes: Set<ChildProcess>;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });

export function localProvider(options: { base: string; binPath: string }): SandboxProvider {
  const sandboxes = new Map<string, LocalSandbox>();
  const snapshots = join(options.base, "snapshots");
  mkdirSync(snapshots, { recursive: true });
  mkdirSync(T3_DOWNLOADS, { recursive: true });
  const rootOf = (ref: string) => join(options.base, "sandboxes", ref);
  const restore = async (ref: string) => {
    const known = sandboxes.get(ref);
    if (known) return known;
    if (!/^local-[a-f0-9-]{12}$/.test(ref) || !existsSync(rootOf(ref))) return null;
    spawnSync("pkill", ["-9", "-f", `--base-dir ${rootOf(ref)}/home`]);
    const restored: LocalSandbox = { ref, port: await freePort(), metadata: {}, state: "paused", processes: new Set() };
    sandboxes.set(ref, restored);
    return restored;
  };
  const need = async (ref: string) => {
    const sandbox = await restore(ref);
    if (!sandbox || sandbox.state === "gone") throw new Error(`sandbox ${ref} not found`);
    return sandbox;
  };
  const environment = (sandbox: LocalSandbox) => ({
    PATH: `${options.binPath}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    HOME: join(rootOf(sandbox.ref), "user"),
    CLAUDE_CONFIG_DIR: join(rootOf(sandbox.ref), "user", ".claude"),
    SHELL: "/bin/bash",
    T3CLOUD_T3_PORT: String(sandbox.port),
    T3CLOUD_T3_HOST: "127.0.0.1",
    GIT_TERMINAL_PROMPT: "0",
  });
  const stopAll = async (sandbox: LocalSandbox) => {
    for (const child of sandbox.processes) {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    }
    sandbox.processes.clear();
    const pattern = `--base-dir ${rootOf(sandbox.ref)}/home`;
    spawnSync("pkill", ["-9", "-f", pattern]);
    for (let attempt = 0; attempt < 50; attempt++) {
      if (spawnSync("pgrep", ["-f", pattern]).status !== 0) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  return {
    root: (ref) => rootOf(ref),
    async limits() {
      return FALLBACK_LIMITS;
    },
    async prepare(_account, template) {
      return template;
    },
    async create(_account, spec: CreateSandbox) {
      const ref = `local-${crypto.randomUUID().slice(0, 12)}`;
      const root = rootOf(ref);
      if (spec.source.kind === "snapshot") {
        const from = join(snapshots, spec.source.id);
        if (!existsSync(from)) throw new Error(`snapshot ${spec.source.id} not found`);
        const recorded = JSON.parse(readFileSync(join(from, ".origin"), "utf8")) as { root: string };
        cpSync(join(from, "fs"), root, { recursive: true, verbatimSymlinks: true });
        writeFileSync(join(root, ".origin"), recorded.root);
      } else {
        mkdirSync(root, { recursive: true });
      }
      const t3Home = join(root, "user", ".t3");
      mkdirSync(t3Home, { recursive: true });
      if (!existsSync(join(t3Home, "runtime"))) symlinkSync(T3_DOWNLOADS, join(t3Home, "runtime"));
      sandboxes.set(ref, {
        ref,
        port: await freePort(),
        metadata: spec.metadata,
        state: "running",
        processes: new Set(),
      });
      return ref;
    },
    async exec(_account, ref, command, execOptions: ExecOptions = {}): Promise<ExecResult> {
      const sandbox = await need(ref);
      if (sandbox.state !== "running") throw new Error(`sandbox ${ref} is paused`);
      return new Promise((resolve, reject) => {
        const child = spawn("bash", ["-c", command], {
          cwd: rootOf(ref),
          env: environment(sandbox),
        });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), execOptions.timeoutMs ?? 600_000);
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
          execOptions.onOutput?.(String(chunk));
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
          execOptions.onOutput?.(String(chunk));
        });
        child.on("error", reject);
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ exitCode: code ?? 1, stdout, stderr });
        });
      });
    },
    async spawn(_account, ref, command) {
      const sandbox = await need(ref);
      const child = spawn("bash", ["-c", command], {
        cwd: rootOf(ref),
        env: environment(sandbox),
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      sandbox.processes.add(child);
      child.on("exit", () => sandbox.processes.delete(child));
    },
    async writeFile(_account, ref, path, content) {
      await need(ref);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    },
    async snapshot(_account, ref) {
      await need(ref);
      const id = `snap-${crypto.randomUUID().slice(0, 12)}`;
      const to = join(snapshots, id);
      mkdirSync(to, { recursive: true });
      cpSync(rootOf(ref), join(to, "fs"), { recursive: true, verbatimSymlinks: true });
      writeFileSync(join(to, ".origin"), JSON.stringify({ root: rootOf(ref) }));
      return id;
    },
    async deleteSnapshot(_account, id) {
      rmSync(join(snapshots, id), { recursive: true, force: true });
    },
    async pause(_account, ref) {
      const sandbox = await need(ref);
      await stopAll(sandbox);
      sandbox.state = "paused";
    },
    async resume(_account, ref) {
      const sandbox = await need(ref);
      sandbox.state = "running";
    },
    async kill(_account, ref) {
      const sandbox = await restore(ref);
      if (!sandbox) return;
      await stopAll(sandbox);
      sandbox.state = "gone";
      sandboxes.delete(ref);
      rmSync(rootOf(ref), { recursive: true, force: true });
    },
    async state(_account, ref) {
      return (await restore(ref))?.state ?? "gone";
    },
    async keepAlive() {},
    async endpoint(_account, ref): Promise<SandboxEndpoint> {
      const sandbox = await need(ref);
      return {
        http: `http://127.0.0.1:${sandbox.port}`,
        ws: `ws://127.0.0.1:${sandbox.port}`,
        headers: {},
      };
    },
    async list() {
      return [...sandboxes.values()].map((sandbox) => ({
        ref: sandbox.ref,
        metadata: sandbox.metadata,
        state: sandbox.state,
      }));
    },
  };
}
