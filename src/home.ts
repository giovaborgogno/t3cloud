import { execFile, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const t3 = join(import.meta.dir, "..", "node_modules", ".bin", "t3");

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

export async function issueHomeToken(baseDir: string) {
  const { stdout } = await run(t3, [
    "auth",
    "session",
    "issue",
    "--base-dir",
    baseDir,
    "--ttl",
    "30d",
    "--token-only",
  ]);
  return stdout.trim();
}

export async function createPairing(baseDir: string) {
  const { stdout } = await run(t3, ["auth", "pairing", "create", "--base-dir", baseDir, "--json"]);
  return JSON.parse(stdout).credential as string;
}

export async function startHome(dir: string) {
  const baseDir = join(dir, "home");
  const cwd = join(dir, "home-workspace");
  mkdirSync(baseDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const port = await freePort();
  const child = spawn(
    t3,
    ["serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", baseDir],
    {
      cwd,
      detached: true,
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  const signal = (name: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, name);
    } catch {}
  };
  const groupAlive = () => {
    try {
      return Boolean(child.pid) && process.kill(-(child.pid as number), 0);
    } catch {
      return false;
    }
  };
  let stopping = false;
  child.once("exit", (code) => {
    if (stopping) return;
    console.error(`[berth] home T3 server exited with code ${code}`);
    process.exit(1);
  });
  const stop = async () => {
    stopping = true;
    signal("SIGTERM");
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && groupAlive())
      await new Promise((resolve) => setTimeout(resolve, 100));
    signal("SIGKILL");
  };
  process.once("exit", () => signal("SIGKILL"));
  const http = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const up = await fetch(`${http}/`).then(
      (response) => response.ok,
      () => false,
    );
    if (up)
      return {
        http,
        ws: `ws://127.0.0.1:${port}`,
        baseDir,
        token: await issueHomeToken(baseDir),
        stop,
      };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("home T3 server did not start");
}
