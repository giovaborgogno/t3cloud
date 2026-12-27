import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { isSandboxProviderId, SANDBOX_PROVIDERS, type SandboxProviderId } from "@t3cloud/contract";
import { SCREEN_TOOLS } from "../src/sandbox/t3os.ts";
import { shellQuote } from "../src/sandbox/shell-quote.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair } from "./t3.ts";

const chosen = process.env.T3CLOUD_LIVE_SANDBOX ?? "";
const id: SandboxProviderId = isSandboxProviderId(chosen) ? chosen : "docker";
const { name, credentials } = SANDBOX_PROVIDERS[id];
const keys = Object.fromEntries(credentials.map((field) => [field.name, process.env[field.env] ?? ""]));
const LIVE = chosen === id && Object.values(keys).every(Boolean);
const [cpus = 2, memoryGb = 4, diskGb = 10] = (process.env.T3CLOUD_LIVE_SIZE ?? "").split(",").filter(Boolean).map(Number);
const resources = { cpus, memoryGb, diskGb };
const system = process.env.T3CLOUD_LIVE_SYSTEM === "t3os" ? "t3os" : "linux";
const MINUTE = 60_000;

const TWO_AGENTS_WITH_CHROME = `
import json, subprocess, sys, time, uuid
def agent():
    env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/home/user", "CLAUDE_CODE_SESSION_ID": str(uuid.uuid4())}
    return subprocess.Popen(json.loads(sys.argv[1]), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
def ask(agent, method, params):
    agent.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}) + "\\n")
    agent.stdin.flush()
    return json.loads(agent.stdout.readline())["result"]
def use(agent, tool, **arguments):
    return ask(agent, "tools/call", {"name": tool, "arguments": arguments})["content"]
agents = [agent(), agent()]
for one in agents:
    ask(one, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "live", "version": "1"}})
infos = [use(one, "screen_info")[0]["text"] for one in agents]
use(agents[0], "launch", command="google-chrome about:blank")
time.sleep(12)
shots = [next(part["data"] for part in use(one, "screenshot") if part["type"] == "image") for one in agents]
windows = use(agents[0], "windows")[0]["text"]
print(json.dumps({"infos": infos, "windows": windows, "sizes": [len(shot) for shot in shots], "shot": shots[0]}))
for one in agents:
    one.stdin.close()
    one.wait(20)
`;

let harness: Harness;
let owner: Member;
let rpc: RawRpc;

const environment = () => owner.client.call(Ops.environmentsGet, { id: "default" });

async function readFile(cwd: string, relativePath: string) {
  const reply = await rpc.call("projects.readFile", { cwd, relativePath }, 1, 2 * MINUTE);
  if (reply.exit?._tag !== "Success") throw new Error(`readFile ${relativePath}: ${JSON.stringify(reply.exit).slice(0, 400)}`);
  return (reply.exit.value as { contents: string }).contents.trim();
}

describe.skipIf(!LIVE)(`${name}, live`, () => {
  beforeAll(async () => {
    harness = await startHarness({ T3CLOUD_SANDBOX: credentials.length ? "e2b" : id });
    owner = await harness.signUp("owner@example.com");
    rpc = await openRpc(harness, (await pair(harness, owner)).token);
  }, MINUTE);

  afterAll(async () => {
    rpc?.close();
    if (owner) {
      for (const thread of await owner.client.call(Ops.threadsList, {}).catch(() => []))
        await owner.client.call(Ops.threadsDelete, { id: thread.id }).catch(() => undefined);
      const { db, provider } = harness.t3cloud.services;
      const snapshots = [
        ...(await db.$client`select snapshot_ref as id from build where snapshot_ref is not null`),
        ...(await db.$client`select snapshot_id as id from sandbox_image`),
      ];
      const left: unknown[] = [];
      for (const snapshot of snapshots)
        await provider.deleteSnapshot({ provider: id, credentials: keys }, snapshot.id).catch((error: unknown) => left.push(snapshot.id, error));
      if (left.length) console.error(`[live] left behind at ${name}:`, ...left);
    }
    await harness?.close();
  }, 5 * MINUTE);

  const built = async (number: number) => {
    const { build } = await until(environment, ({ build }) => build?.status === "failed" || (build?.status === "ready" && build.number >= number), 25 * MINUTE);
    if (build!.status === "ready") return;
    const { lines } = await owner.client.call(Ops.buildsLogs, { id: build!.id });
    throw new Error(`build failed: ${build!.error}\n${lines.slice(-60).map(({ text }) => text).join("\n")}`);
  };

  const works = (reply: Awaited<ReturnType<RawRpc["call"]>>) => {
    if (failureTag(reply)) throw new Error(JSON.stringify(reply.exit).slice(0, 1500));
    return reply;
  };

  test("a thread is built, answers through the gateway, sleeps, wakes and is removed", async () => {
    if (!credentials.length) await built(1);
    await owner.client.call(Ops.environmentsUpdate, {
      id: "default",
      repositories: [{ url: "octocat/Hello-World" }],
      setupScript: 'echo "$GREETING" > Hello-World/greeting.txt; id -u > Hello-World/setup-user.txt; free -g | awk "NR==2{print \\$2}" > Hello-World/memory.txt; echo kept > ~/from-setup.txt',
      variables: [{ name: "GREETING", value: "hola", secret: true }],
      providers: ["codex"],
      ...(credentials.length ? {} : { system }),
      ...(credentials.length ? {} : { resources }),
    });
    if (credentials.length) await harness.t3cloud.services.db.$client`update environment set resources = ${JSON.stringify(resources)}::text::jsonb, system = ${system}`;
    if (credentials.length) await owner.client.call(Ops.accountSetSandboxKey, { ...(keys as { apiKey: string }), provider: id });
    const started = Date.now();
    const took = (what: string) => console.log(`[live] ${name}: ${what} after ${((Date.now() - started) / 1000).toFixed(0)} s`);
    await built(credentials.length ? 1 : 2);
    took("the build was ready");

    const shell = await rpc.call("orchestration.subscribeShell", {}, 1, MINUTE);
    const { projects } = (shell.chunks[0] as { snapshot: { projects: { id: string; title: string }[] } }).snapshot;
    const threadId = crypto.randomUUID();
    const launched = works(await rpc.call("orchestration.launchThread", launchPayload(projects[0]!.id, threadId), 1, 5 * MINUTE));
    took("the thread started");
    const tree = (launched.exit!.value as { projection: { thread: { worktreePath: string } } }).projection.thread.worktreePath;
    const { provider, db } = harness.t3cloud.services;
    const account = { provider: id, credentials: keys };
    const [{ organization_id: organization }] = await db.$client`select organization_id from environment`;
    const mine = async () => (await provider.list(account)).filter(({ metadata }) => metadata.t3cloudOrganization === organization);
    const [{ ref }] = await db.$client`select provider_ref as ref from sandbox where thread_id = ${threadId}`;
    const measured = await provider.exec(account, ref, `nproc; free -g | awk 'NR==2{print $2}'; df -BG --output=size ${provider.root(account, ref)} | tail -1; df -BG --output=size ~/ | tail -1`);
    const [realCpus = 0, realMemoryGb = 0, realDiskGb = 0, homeDiskGb = 0] = measured.stdout.trim().split("\n").map((line) => parseInt(line, 10));
    console.log(`[live] ${name}: asked for ${cpus}/${memoryGb}/${diskGb}, the thread sees ${realCpus}/${realMemoryGb}/${realDiskGb}`);
    expect(realCpus).toBeGreaterThanOrEqual(cpus);
    expect(realDiskGb).toBeGreaterThanOrEqual(Math.floor(diskGb * 0.9) - 1);
    expect(homeDiskGb).toBe(realDiskGb);
    expect((await provider.exec(account, ref, "cat ~/from-setup.txt")).stdout.trim()).toBe("kept");
    expect(await readFile(tree, "greeting.txt")).toBe("hola");
    expect(await readFile(tree, "README")).toContain("Hello World");
    expect(await readFile(tree, "setup-user.txt")).toBe("0");
    expect(Number(await readFile(tree, "memory.txt"))).toBeGreaterThanOrEqual(memoryGb - 1);
    const eachAgentHasAScreen = async (when: string) => {
      if (system !== "t3os") return;
      const { transport } = SCREEN_TOOLS as { transport: { command: string; args: readonly string[] } };
      const server = JSON.stringify([transport.command, ...transport.args]);
      const { exitCode, stdout, stderr } = await provider.exec(account, ref, `python3 - ${shellQuote(server)}`, { stdin: TWO_AGENTS_WITH_CHROME, timeoutMs: 2 * MINUTE });
      if (exitCode) throw new Error(`no screens ${when}: ${stderr.slice(-1500)}`);
      const { shot, ...seen } = JSON.parse(stdout) as { shot: string; infos: string[]; sizes: number[]; windows: string };
      console.log(`[live] ${name}: screens ${when}`, seen);
      if (process.env.T3CLOUD_LIVE_SCREENSHOTS) await Bun.write(`${process.env.T3CLOUD_LIVE_SCREENSHOTS}/${when}.png`, Buffer.from(shot, "base64"));
      expect(new Set(seen.infos.map((info) => /:1\d\d/.exec(info)?.[0])).size).toBe(2);
      expect(seen.windows).toMatch(/chrome/i);
    };
    await eachAgentHasAScreen("while-new");
    works(await rpc.call("projects.writeFile", { cwd: tree, relativePath: "greeting.txt", contents: "chau" }, 1, MINUTE));

    expect((await owner.client.call(Ops.threadsSleep, { id: threadId })).sandbox?.state).toBe("asleep");
    took("it fell asleep");
    expect(await readFile(tree, "greeting.txt")).toBe("chau");
    expect((await owner.client.call(Ops.threadsGet, { id: threadId })).sandbox?.state).toBe("awake");
    took("it woke up");
    await eachAgentHasAScreen("after-waking");

    await owner.client.call(Ops.threadsDelete, { id: threadId });
    expect(await until(mine, (left) => left.length === 0, 3 * MINUTE)).toEqual([]);
  }, 30 * MINUTE);
});
