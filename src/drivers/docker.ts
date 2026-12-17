import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SandboxDriver, SandboxEndpoint, SandboxSpec } from "./types.ts";

const run = promisify(execFile);
const SERVER_PORT = "3773";

async function docker(...args: string[]): Promise<string> {
  const { stdout } = await run("docker", args, { maxBuffer: 8 * 1024 * 1024 });
  return stdout.trim();
}

export function dockerDriver(image: string, env: Record<string, string> = {}): SandboxDriver {
  return {
    name: "docker",
    create: async (spec: SandboxSpec) => ({
      handle: await docker(
        "run",
        "--detach",
        "--name",
        `berth-${spec.id}`,
        "--label",
        `berth.sandbox=${spec.id}`,
        "--env",
        `BERTH_WORKSPACE=${spec.workspace}`,
        "--env",
        `BERTH_REPO=${spec.repo ?? ""}`,
        ...Object.entries(env).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
        "--publish",
        `127.0.0.1::${SERVER_PORT}`,
        image,
      ),
    }),
    start: async (handle) => void (await docker("start", handle)),
    stop: async (handle) => void (await docker("stop", "--time", "10", handle)),
    delete: async (handle) => void (await docker("rm", "--force", "--volumes", handle)),
    endpoint: async (handle): Promise<SandboxEndpoint> => {
      const mapping = await docker("port", handle, `${SERVER_PORT}/tcp`);
      const hostPort = mapping.split("\n")[0]!.split(":").at(-1);
      return { http: `http://127.0.0.1:${hostPort}`, ws: `ws://127.0.0.1:${hostPort}` };
    },
    issueToken: (handle) =>
      docker(
        "exec",
        handle,
        "sh",
        "-c",
        'exec t3 auth session issue --base-dir "$BERTH_HOME" --ttl 30d --token-only 2>/dev/null',
      ),
    isRunning: async (handle) =>
      (await docker("inspect", "--format", "{{.State.Running}}", handle)) === "true",
  };
}
