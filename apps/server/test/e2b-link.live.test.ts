import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { startLaptop } from "./fixtures/laptop.ts";
import { link } from "./fixtures/link.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import type { RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair } from "./t3.ts";

const LIVE = process.env.T3CLOUD_LIVE_E2B === "1" && Boolean(process.env.E2B_API_KEY);
const BUILD_TIMEOUT = 20 * 60_000;
const REPOSITORY = "https://github.com/octocat/Hello-World.git";

let harness: Harness;
let owner: Member;
let rpc: RawRpc;
let laptop: Awaited<ReturnType<typeof startLaptop>>;

const ok = async (from: RawRpc, method: string, payload: unknown, timeoutMs = 240_000) => {
  const { exit } = await from.call(method, payload, 1, timeoutMs);
  if (exit?._tag !== "Success") throw new Error(`${method}: ${JSON.stringify(exit).slice(0, 1500)}`);
  return exit.value as Record<string, any>;
};
const inSandbox = async (threadId: string, command: string) => {
  const { exitCode, stdout, stderr } = await (await harness.t3cloud.fleet.workshop(threadId)).run(command, 60_000);
  if (exitCode !== 0) throw new Error(stderr || `exit code ${exitCode}`);
  return stdout.trim();
};

describe.skipIf(!LIVE)("a machine linked to t3cloud on E2B, live", () => {
  beforeAll(async () => {
    harness = await startHarness({ T3CLOUD_SANDBOX: "e2b", E2B_API_KEY: process.env.E2B_API_KEY ?? "" });
    owner = await harness.signUp("owner@example.com");
    [laptop, rpc] = await Promise.all([startLaptop(REPOSITORY), pair(harness, owner).then(({ token }) => openRpc(harness, token))]);
  }, 180_000);

  afterAll(async () => {
    rpc?.close();
    await laptop?.close();
    for (const { id } of owner ? await owner.client.call(Ops.threadsList, {}).catch(() => []) : [])
      await owner.client.call(Ops.threadsDelete, { id }).catch(() => undefined);
    for (const { id } of owner ? await owner.client.call(Ops.environmentsList, {}).catch(() => []) : [])
      await harness.t3cloud.fleet.deleteEnvironmentResources(id).catch(() => undefined);
    await harness?.close();
  }, 180_000);

  test("moves a thread with its uncommitted work and delegates from a branch", async () => {
    const { id } = await owner.client.call(Ops.environmentsCreate, { name: "hello", repositories: [{ url: REPOSITORY }], providers: ["codex"] });
    const environment = await until(() => owner.client.call(Ops.environmentsGet, { id }), ({ build }) => build?.status === "ready" || build?.status === "failed", BUILD_TIMEOUT);
    expect(environment.build).toMatchObject({ status: "ready" });

    const projectId = crypto.randomUUID();
    const threadId = crypto.randomUUID();
    await ok(laptop.rpc, "projects.mutate", { type: "project.create", commandId: crypto.randomUUID(), projectId, title: "hello", workspaceRoot: laptop.checkout });
    await ok(laptop.rpc, "orchestration.launchThread", launchPayload(projectId, threadId));
    await laptop.run(`set -e; cd ${laptop.checkout}; git checkout -q -b from-laptop; echo one > committed.txt; git add .; git commit -qm local
echo staged > staged.txt; git add staged.txt; echo loose > loose.txt; printf '\\000\\377' > binary.bin`);

    const { code } = await owner.client.call(Ops.connectionsCreate, {});
    const { environmentId } = await ok(laptop.rpc, "peerLinks.link", { url: harness.url, pairingCode: code, access: "full-access" });
    const { options } = await ok(laptop.rpc, "threadHandoff.options", { threadId });
    expect(options).toMatchObject([{ environmentId, reason: null }]);
    let started = Date.now();
    const moved = await ok(laptop.rpc, "threadHandoff.start", { threadId, environmentId });
    console.log(`[live] moved a thread to E2B in ${Date.now() - started} ms`);
    expect(moved.state).toBe("departed");

    const shell = await rpc.call("orchestration.subscribeShell", {}, 1, 30_000);
    const { threads } = (shell.chunks[0] as { snapshot: { threads: { id: string; worktreePath: string }[] } }).snapshot;
    const cwd = threads.find((thread) => thread.id === moved.threadId)!.worktreePath;
    expect(await ok(rpc, "projects.readFile", { cwd, relativePath: "loose.txt" })).toMatchObject({ contents: "loose\n" });
    const { root } = await harness.t3cloud.fleet.workshop(moved.threadId);
    expect(await inSandbox(moved.threadId, `cd "$(dirname "$(find ${root}/t -maxdepth 5 -name .git | head -1)")" && git status --short --branch && git log -1 --format=%s && od -An -tx1 binary.bin | tr -d ' '`))
      .toBe("## from-laptop\nA  staged.txt\n?? binary.bin\n?? loose.txt\nlocal\n00ff");

    await owner.client.call(Ops.threadsSleep, { id: moved.threadId });
    const linked = await link(harness, owner);
    started = Date.now();
    expect((await linked.call("t3_thread_read", { threadId: moved.threadId })).ok).toBe(true);
    console.log(`[live] woke a moved thread over a link in ${Date.now() - started} ms`);

    const cloudProject = (await linked.call("t3_project_list", { limit: 100 })).value.projects.find((project: any) => project.repositoryIdentity?.canonicalKey === "github.com/octocat/hello-world");
    const delegated = await linked.call("t3_thread_launch", {
      projectId: cloudProject.id, title: "delegated", modelSelection: { instanceId: "codex", model: "gpt-5" },
      workspaceStrategy: { type: "worktree", baseRef: "test", branch: "from-test" },
    });
    expect(delegated).toMatchObject({ ok: true });
    expect((await ok(laptop.rpc, "peerLinks.unlink", { environmentId })).endedThere).toBe(true);
  }, 2 * BUILD_TIMEOUT);
});
