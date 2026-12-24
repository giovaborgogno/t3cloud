import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair } from "./t3.ts";

const LIVE = process.env.T3CLOUD_LIVE_E2B === "1" && Boolean(process.env.E2B_API_KEY);
const BUILD_TIMEOUT = 20 * 60_000;

let harness: Harness;
let owner: Member;
let rpc: RawRpc;
const environments: string[] = [];

async function untilReady(member: Member, id: string) {
  const deadline = Date.now() + BUILD_TIMEOUT;
  for (;;) {
    const environment = await member.client.call(Ops.environmentsGet, { id });
    if (environment.build?.status === "ready" && environment.readyBuild) return environment;
    if (environment.build?.status === "failed") {
      const logs = await member.client.call(Ops.buildsLogs, { id: environment.build.id });
      throw new Error(`build failed: ${environment.build.error}\n${logs.lines.map((line) => line.text).join("\n")}`);
    }
    if (Date.now() > deadline) throw new Error("build did not finish");
    await Bun.sleep(3000);
  }
}

async function projectFor(title: string) {
  const shell = await rpc.call("orchestration.subscribeShell", {}, 1, 30_000);
  const projects = (shell.chunks[0] as { snapshot: { projects: Array<{ id: string; title: string; workspaceRoot: string }> } }).snapshot.projects;
  const project = projects.find((candidate) => candidate.title === title);
  if (!project) throw new Error(`no project ${title} in ${projects.map((candidate) => candidate.title).join(", ")}`);
  return project;
}

async function readFile(cwd: string, relativePath: string) {
  const reply = await rpc.call("projects.readFile", { cwd, relativePath }, 1, 120_000);
  if (reply.exit?._tag !== "Success") throw new Error(`readFile ${relativePath}: ${JSON.stringify(reply.exit).slice(0, 400)}`);
  return (reply.exit.value as { contents: string }).contents;
}

describe.skipIf(!LIVE)("E2B, live", () => {
  beforeAll(async () => {
    harness = await startHarness({ T3CLOUD_SANDBOX: "e2b", E2B_API_KEY: process.env.E2B_API_KEY ?? "" });
    owner = await harness.signUp("owner@example.com");
    const { token } = await pair(harness, owner);
    rpc = await openRpc(harness, token);
  }, 60_000);

  afterAll(async () => {
    rpc?.close();
    const all = owner ? await owner.client.call(Ops.environmentsList, {}).catch(() => []) : [];
    for (const id of new Set([...environments, ...all.map((environment) => environment.id)]))
      await harness.t3cloud.fleet.deleteEnvironmentResources(id).catch(() => undefined);
    await harness?.close();
  }, 180_000);

  test("t3cloud reads the E2B team's limits without building anything", async () => {
    const listed = async () =>
      (await (await fetch("https://api.e2b.app/templates", { headers: { "X-API-Key": process.env.E2B_API_KEY ?? "" } })).json()) as unknown[];
    const before = (await listed()).length;
    const limits = (await owner.client.call(Ops.accountGet, {})).sandboxAccount.limits;
    expect(limits?.cpus).toBeGreaterThanOrEqual(2);
    expect(limits?.memoryGb).toBeGreaterThanOrEqual(2);
    expect(limits?.diskGb).toBeGreaterThanOrEqual(5);
    console.log(`[live] the E2B team may run ${limits?.cpus} vCPUs, ${limits?.memoryGb} GB, ${limits?.diskGb} GB of disk`);
    expect((await listed()).length).toBe(before);
  });

  test("a clone cancelled while t3cloud talks to its sandbox stops at once and can be retried", async () => {
    const projectId = crypto.randomUUID();
    await rpc.call("projectClone.start", {
      projectId, title: "cancelled", createdAt: new Date().toISOString(), destinationPath: "~/cancelled", remoteUrl: "https://github.com/octocat/git-consortium",
    }, 1, 30_000);
    const { id: environmentId } = (await owner.client.call(Ops.environmentsList, {})).find(({ name }) => name === "cancelled")!;
    const builds = () => owner.client.call(Ops.buildsList, { environmentId });
    const [first] = await builds();
    await until(() => owner.client.call(Ops.buildsLogs, { id: first!.id }), ({ lines }) => lines.some(({ text }) => text.startsWith("Reading what T3 Code needs")), 120_000);
    expect((await rpc.call("projectClone.cancel", { projectId })).exit?.value).toEqual({ applied: true });
    expect((await rpc.call("projectClone.retry", { projectId }, 1, 10_000)).exit?.value).toEqual({ applied: true });
    await untilReady(owner, environmentId);
    expect((await builds()).map(({ status }) => status)).toEqual(["ready", "failed"]);
  }, BUILD_TIMEOUT);

  test("two environments with different repositories, variables, networks and providers", async () => {
    const hello = await owner.client.call(Ops.environmentsCreate, {
      name: "hello",
      repositories: [{ url: "octocat/Hello-World" }],
      setupScript: 'echo "$GREETING" > Hello-World/greeting.txt; (codex --version || echo none) > Hello-World/tools.txt 2>&1',
      variables: [
        { name: "GREETING", value: "hola desde hello", secret: false },
        { name: "HELLO_TOKEN", value: "live-secret-hello", secret: true },
      ],
      providers: ["codex"],
    });
    environments.push(hello.id);
    const spoon = await owner.client.call(Ops.environmentsCreate, {
      name: "spoon",
      repositories: [{ url: "octocat/Spoon-Knife", folder: "spoon" }],
      setupScript:
        'echo "$GREETING" > spoon/greeting.txt; (curl -s -o /dev/null -m 10 -w "%{http_code}" https://example.com || echo blocked) > spoon/network.txt; (claude --version || echo none) > spoon/tools.txt 2>&1; apt-get install -y -q jq >/dev/null && id -u > spoon/setup-user.txt; nproc > spoon/cpus.txt; free -g | awk "NR==2{print \\$2}" > spoon/memory.txt; df -BG --output=avail / | tail -1 | tr -dc 0-9 > spoon/disk.txt; su user -c "sudo -n true" && echo yes > spoon/sudo.txt',
      resources: { cpus: 4, memoryGb: 8, diskGb: 20 },
      variables: [{ name: "GREETING", value: "hola desde spoon", secret: false }],
      network: { mode: "limited", hosts: [], packageManagers: true },
      providers: ["claudeAgent", "opencode"],
    });
    environments.push(spoon.id);

    const [readyHello, readySpoon] = await Promise.all([untilReady(owner, hello.id), untilReady(owner, spoon.id)]);
    const helloBuild = await owner.client.call(Ops.buildsGet, { id: readyHello.readyBuild!.id });
    const spoonBuild = await owner.client.call(Ops.buildsGet, { id: readySpoon.readyBuild!.id });
    expect(helloBuild.providers).toEqual(["codex"]);
    expect([...spoonBuild.providers].sort()).toEqual(["claudeAgent", "opencode"]);

    const config = await rpc.call("server.getConfig", {});
    const statuses = (config.exit!.value as { providers: Array<{ instanceId: string; message?: string }> }).providers;
    expect(statuses.map((provider) => provider.message ?? "").filter((message) => message.includes("has not been checked"))).toEqual([]);

    const helloProject = await projectFor("hello");
    const spoonProject = await projectFor("spoon");

    const helloThread = crypto.randomUUID();
    const launchedHello = await rpc.call("orchestration.launchThread", launchPayload(helloProject.id, helloThread), 1, 180_000);
    expect(launchedHello.exit?._tag).toBe("Success");
    const helloTree = (launchedHello.exit!.value as { projection: { thread: { worktreePath: string } } }).projection.thread.worktreePath;
    expect(helloTree).toEndWith(`/t/${helloThread}/workspace/Hello-World`);
    expect((await readFile(helloTree, "greeting.txt")).trim()).toBe("hola desde hello");
    expect(await readFile(helloTree, "README")).toContain("Hello World");
    expect(await readFile(helloTree, "tools.txt")).not.toContain("none");

    const spoonThread = crypto.randomUUID();
    const wrongProvider = await rpc.call(
      "orchestration.launchThread",
      launchPayload(spoonProject.id, spoonThread),
      1,
      60_000,
    );
    expect(failureTag(wrongProvider)).toBe("EnvironmentAuthorizationError");
    const launchedSpoon = await rpc.call(
      "orchestration.launchThread",
      { ...launchPayload(spoonProject.id, spoonThread), modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-4-5" } },
      1,
      180_000,
    );
    expect(launchedSpoon.exit?._tag).toBe("Success");
    const spoonTree = (launchedSpoon.exit!.value as { projection: { thread: { worktreePath: string } } }).projection.thread.worktreePath;
    expect((await readFile(spoonTree, "greeting.txt")).trim()).toBe("hola desde spoon");
    expect((await readFile(spoonTree, "setup-user.txt")).trim()).toBe("0");
    expect((await readFile(spoonTree, "cpus.txt")).trim()).toBe("4");
    expect(Number((await readFile(spoonTree, "memory.txt")).trim())).toBeGreaterThanOrEqual(7);
    expect(Number((await readFile(spoonTree, "disk.txt")).trim())).toBeGreaterThanOrEqual(18);
    expect((await readFile(spoonTree, "sudo.txt")).trim()).toBe("yes");
    const rewrite = await rpc.call("projects.writeFile", { cwd: spoonTree, relativePath: "setup-user.txt", contents: "thread" }, 1, 60_000);
    expect(rewrite.exit?._tag).toBe("Success");
    expect(await readFile(spoonTree, "setup-user.txt")).toBe("thread");
    expect(await readFile(spoonTree, "index.html")).toContain("Spoon-Knife");
    expect((await readFile(spoonTree, "network.txt")).trim()).not.toBe("200");
    expect(await readFile(spoonTree, "tools.txt")).not.toContain("none");

    const crossed = await rpc.call("projects.readFile", { cwd: helloTree.replace(helloThread, spoonThread).replace("Hello-World", "spoon"), relativePath: "../../../../../etc/passwd" }, 1, 60_000);
    expect(crossed.exit?._tag).not.toBe("Success");

    const slept = await owner.client.call(Ops.threadsSleep, { id: helloThread });
    expect(slept.sandbox?.state).toBe("asleep");
    const started = Date.now();
    expect((await readFile(helloTree, "greeting.txt")).trim()).toBe("hola desde hello");
    console.log(`[live] woke a sleeping E2B sandbox and read a file in ${Date.now() - started} ms`);
    expect((await owner.client.call(Ops.threadsGet, { id: helloThread })).sandbox?.state).toBe("awake");

    await owner.client.call(Ops.threadsDelete, { id: helloThread });
    await owner.client.call(Ops.threadsDelete, { id: spoonThread });
    expect(await owner.client.call(Ops.threadsList, {})).toEqual([]);
  }, 2 * BUILD_TIMEOUT);
});
