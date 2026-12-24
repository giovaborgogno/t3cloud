import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RESOURCES } from "@t3cloud/contract";
import { socketUrl } from "../../src/sandbox/endpoint.ts";
import { sandboxGate } from "../../src/sandbox/gate.ts";
import { localSandboxes } from "../../src/sandbox/local.ts";
import { LOCAL_ACCOUNT as account } from "../../src/sandbox/provider.ts";
import { untilT3Answers } from "../../src/sandbox/upstream.ts";
import { RawRpc } from "../rpc.ts";

export async function startLaptop(repository: string) {
  const base = mkdtempSync(join(tmpdir(), "t3cloud-laptop-"));
  const provider = sandboxGate({ local: localSandboxes({ base, binPath: join(import.meta.dir, "../../../../node_modules/.bin") }) });
  const ref = await provider.create(account, { source: { kind: "template", name: "laptop" }, resources: DEFAULT_RESOURCES, metadata: {}, network: { allowOut: null } });
  const root = provider.root(account, ref);
  const checkout = `${root}/code`;
  const run = async (command: string) => {
    const { exitCode, stdout, stderr } = await provider.exec(account, ref, command);
    if (exitCode !== 0) throw new Error(stderr || `exit code ${exitCode}`);
    return stdout.trim();
  };
  await run(`git config --global user.name laptop && git config --global user.email laptop@localhost && git clone -q ${repository} ${checkout}`);
  await provider.spawn(account, ref, `exec t3 serve --host 127.0.0.1 --port "$T3CLOUD_T3_PORT" --base-dir ${root}/home --no-browser >${root}/t3.log 2>&1`);
  const endpoint = await provider.endpoint(account, ref, 0);
  await untilT3Answers(endpoint);
  const token = (await run(`t3 auth session issue --base-dir ${root}/home --ttl 1d --label test --token-only 2>/dev/null`)).split("\n").at(-1)!;
  const rpc = await RawRpc.open(socketUrl(endpoint, "/ws?orchestrationProtocol=2"), { authorization: `Bearer ${token}` });
  const close = async () => {
    rpc.close();
    await provider.kill(account, ref);
    rmSync(base, { recursive: true, force: true });
  };
  return { rpc, checkout, run, close };
}
