import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const t3 = join(import.meta.dir, "..", "node_modules", ".bin", "t3");

const HUB_SECRETS = ["BERTH_MASTER_KEY", "BERTH_ADMIN_TOKEN", "DATABASE_URL", "E2B_API_KEY"];
const SIGNED_IN_ELSEWHERE = {
  CLAUDE_CODE_OAUTH_TOKEN: {
    placeholder: "sk-ant-oat01-berth-placeholder",
    files: [".claude/.credentials.json"],
    alternatives: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  },
  OPENAI_API_KEY: {
    placeholder: "sk-berth-placeholder",
    files: [".codex/auth.json"],
    alternatives: [],
  },
};

function homeEnvironment() {
  const env = { ...process.env };
  for (const name of HUB_SECRETS) delete env[name];
  for (const [name, provider] of Object.entries(SIGNED_IN_ELSEWHERE)) {
    const signedIn =
      env[name] ||
      provider.alternatives.some((alternative) => env[alternative]) ||
      provider.files.some((file) => existsSync(join(homedir(), file)));
    if (!signedIn) env[name] = provider.placeholder;
  }
  return env;
}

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

async function leftoverServers(baseDir: string) {
  const { stdout } = await run("ps", ["-eo", "pid=,command="]).catch(() => ({ stdout: "" }));
  const flag = `--base-dir ${baseDir}`;
  return stdout.split("\n").flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!match) return [];
    const [, pid, command] = match;
    const at = command.indexOf(flag);
    const ownsBaseDir = at >= 0 && /^(\s|$)/.test(command.slice(at + flag.length));
    return ownsBaseDir && / serve /.test(command) && Number(pid) !== process.pid ? [Number(pid)] : [];
  });
}

async function stopLeftoverServers(baseDir: string) {
  const pids = await leftoverServers(baseDir);
  if (!pids.length) return;
  console.log(`[berth] stopping the T3 server an earlier run left behind on ${baseDir}`);
  const send = (name: NodeJS.Signals) => {
    for (const pid of pids)
      try {
        process.kill(pid, name);
      } catch {}
  };
  send("SIGTERM");
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && (await leftoverServers(baseDir)).length)
    await new Promise((resolve) => setTimeout(resolve, 200));
  send("SIGKILL");
}

export async function startHome(dir: string) {
  const baseDir = join(dir, "home");
  await stopLeftoverServers(baseDir);
  const cwd = join(dir, "home-workspace");
  mkdirSync(baseDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const port = await freePort();
  const child = spawn(
    t3,
    ["serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", baseDir],
    {
      cwd,
      env: homeEnvironment(),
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
