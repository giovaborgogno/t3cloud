import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { GateEntry } from "./gate.ts";
import type { SandboxAdapter, SandboxState } from "./sdk/adapter.ts";

const T3_DOWNLOADS = join(homedir(), ".cache", "t3cloud", "t3-runtime");

const INPUT_CHARS = 60_000;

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

export function localSandboxes(options: { base: string; binPath: string }): GateEntry {
  const sandboxes = new Map<string, LocalSandbox>();
  mkdirSync(options.base, { recursive: true });
  const base = realpathSync(options.base);
  const snapshots = join(base, "snapshots");
  mkdirSync(snapshots, { recursive: true });
  mkdirSync(T3_DOWNLOADS, { recursive: true });
  const rootOf = (ref: string) => join(base, "sandboxes", ref);
  const restore = async (ref: string) => {
    const known = sandboxes.get(ref);
    if (known) return known;
    if (!/^local-[a-f0-9-]{12}$/.test(ref) || !existsSync(rootOf(ref))) return null;
    spawnSync("pkill", ["-9", "-f", `/sandboxes/${ref}/home`]);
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
    GIT_CONFIG_NOSYSTEM: "1",
  });
  const stopAll = async (sandbox: LocalSandbox) => {
    for (const child of sandbox.processes) {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    }
    sandbox.processes.clear();
    const pattern = `/sandboxes/${sandbox.ref}/home`;
    spawnSync("pkill", ["-9", "-f", pattern]);
    for (let attempt = 0; attempt < 50; attempt++) {
      if (spawnSync("pgrep", ["-f", pattern]).status !== 0) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  const adapter: SandboxAdapter = {
    inputChars: INPUT_CHARS,
    async limits() {
      return SANDBOX_PROVIDERS.e2b.limits;
    },
    async hasImage() {
      return true;
    },
    async buildImage() {},
    async create({ source, labels }) {
      const ref = `local-${crypto.randomUUID().slice(0, 12)}`;
      const root = rootOf(ref);
      if (source.kind === "snapshot") {
        const from = join(snapshots, source.id);
        if (!existsSync(from)) throw new Error(`snapshot ${source.id} not found`);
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
        metadata: labels,
        state: "running",
        processes: new Set(),
      });
      return ref;
    },
    async run(ref, { command, timeoutMs, stdin, onOutput }) {
      const sandbox = await need(ref);
      if (sandbox.state !== "running") throw new Error(`sandbox ${ref} is paused`);
      return new Promise<number>((resolve, reject) => {
        const child = spawn("bash", ["-c", command], {
          cwd: rootOf(ref),
          env: environment(sandbox),
        });
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        child.stdin.on("error", () => undefined);
        child.stdin.end(stdin ?? "");
        child.stdout.on("data", (chunk) => onOutput("stdout", String(chunk)));
        child.stderr.on("data", (chunk) => onOutput("stderr", String(chunk)));
        child.on("error", reject);
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve(code ?? 1);
        });
      });
    },
    async start(ref, command) {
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
    async writeFile(ref, path, content) {
      await need(ref);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    },
    async snapshot(ref) {
      await need(ref);
      const id = `snap-${crypto.randomUUID().slice(0, 12)}`;
      const to = join(snapshots, id);
      mkdirSync(to, { recursive: true });
      cpSync(rootOf(ref), join(to, "fs"), { recursive: true, verbatimSymlinks: true });
      writeFileSync(join(to, ".origin"), JSON.stringify({ root: rootOf(ref) }));
      return id;
    },
    async deleteSnapshot(id) {
      rmSync(join(snapshots, id), { recursive: true, force: true });
    },
    async pause(ref) {
      const sandbox = await need(ref);
      await stopAll(sandbox);
      sandbox.state = "paused";
    },
    async resume(ref) {
      const sandbox = await need(ref);
      sandbox.state = "running";
    },
    async destroy(ref) {
      const sandbox = await restore(ref);
      if (!sandbox) return;
      await stopAll(sandbox);
      sandbox.state = "gone";
      sandboxes.delete(ref);
      rmSync(rootOf(ref), { recursive: true, force: true });
    },
    async state(ref) {
      return (await restore(ref))?.state ?? "gone";
    },
    async keepRunning() {},
    async preview(ref) {
      const sandbox = await need(ref);
      return { url: `http://127.0.0.1:${sandbox.port}`, headers: {} };
    },
    async list() {
      return [...sandboxes.values()].map((sandbox) => ({
        ref: sandbox.ref,
        metadata: sandbox.metadata,
        state: sandbox.state,
      }));
    },
  };

  return { label: "local", root: rootOf, open: () => adapter };
}
