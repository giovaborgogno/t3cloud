import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Ops from "@t3cloud/contract";
import { Fleet } from "../src/core/fleet.ts";
import { ShellHub } from "../src/core/shell.ts";
import { LOCAL_ACCOUNT } from "../src/sandbox/provider.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import type { RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "t3cloud-prewarm-")));
const origin = join(folder, "origin");
let harness: Harness;
let alice: Member;
let bob: Member;
let rpc: RawRpc;
let bobRpc: RawRpc;
let environmentId: string;
let projectId: string;

const push = (content: string) => {
  writeFileSync(join(origin, "file"), content);
  const { exitCode, stderr } = Bun.spawnSync(["bash", "-c", "git add file && git -c user.name=t -c user.email=t@example.com commit -qm change"], { cwd: origin });
  if (exitCode) throw new Error(String(stderr));
};
const sandboxes = async () => (await harness.t3cloud.services.provider.list(LOCAL_ACCOUNT)).map(({ ref }) => ref).sort();
const compose = (project = projectId, from = rpc) => from.call("server.refreshProviders", { cwd: `/t3cloud/p/${project}`, instanceId: "codex" });
const warm = () => harness.t3cloud.fleet["warm"];
const settled = async () => {
  await until(async () => warm().size, (size) => size > 0);
  await Promise.all([...warm().values()].map(({ ready }) => ready));
};
const discarded = () => until(async () => harness.t3cloud.fleet["discarding"].size, (size) => size === 0);
const sql = () => harness.t3cloud.services.db.$client;
const launch = async (project = projectId, from = rpc) => {
  const threadId = crypto.randomUUID();
  const { exit } = await from.call("orchestration.launchThread", launchPayload(project, threadId), 1, 60_000);
  expect(exit?._tag).toBe("Success");
  const [row] = await sql()`select provider_ref, root, state from sandbox where thread_id = ${threadId}`;
  return { threadId, ref: row.provider_ref as string, state: row.state as string, workspace: `${row.root}/t/${threadId}/workspace`, root: row.root as string };
};

beforeAll(async () => {
  Bun.spawnSync(["git", "init", "-q", "-b", "main", origin]);
  push("one");
  harness = await startHarness({ T3CLOUD_SIGNUP: "open" });
  const { provider } = harness.t3cloud.services;
  const exec = provider.exec.bind(provider);
  provider.exec = (account, ref, command, options) => exec(account, ref, command.replaceAll(/'?https:\/\/example\.com\/team\/app[^\s']*'?/g, origin), options);
  [alice, bob] = await Promise.all(["alice", "bob"].map((name) => harness.signUp(`${name}@example.com`))) as [Member, Member];
  const [environment, connection, bobConnection] = await Promise.all([
    readyEnvironment(alice, "app", { repositories: [{ url: "https://example.com/team/app.git" }] }), pair(harness, alice), pair(harness, bob),
  ]);
  environmentId = environment.id;
  projectId = environment.repositories[0]!.id;
  [rpc, bobRpc] = await Promise.all([openRpc(harness, connection.token), openRpc(harness, bobConnection.token)]);
}, 90_000);

afterAll(async () => {
  rpc?.close();
  bobRpc?.close();
  await harness?.close();
  rmSync(folder, { recursive: true, force: true });
}, 60_000);

test("a thread starts with commits pushed after the build", async () => {
  push("two");
  const { workspace } = await launch();
  expect(readFileSync(join(workspace, "app", "file"), "utf8")).toBe("two");
  expect(await alice.client.call(Ops.buildsList, { environmentId })).toHaveLength(1);
}, 60_000);

test("writing a message prepares one sandbox, and the thread takes it", async () => {
  const before = await sandboxes();
  push("three");
  await Promise.all([compose(), compose()]);
  await settled();
  const [ready] = (await sandboxes()).filter((ref) => !before.includes(ref));
  expect(await sandboxes()).toHaveLength(before.length + 1);
  const thread = await launch();
  expect(thread).toMatchObject({ ref: ready, state: "awake" });
  expect(readFileSync(join(thread.workspace, "app", "file"), "utf8")).toBe("three");
  expect(existsSync(join(thread.root, "build", "workspace"))).toBe(false);
  expect(warm().size).toBe(0);
  const next = await launch();
  expect(next.ref).not.toBe(ready);
  await alice.client.call(Ops.threadsSleep, { id: thread.threadId });
  await alice.client.call(Ops.threadsWake, { id: thread.threadId });
  expect((await alice.client.call(Ops.threadsGet, { id: thread.threadId })).id).toBe(thread.threadId);
}, 90_000);

test("nobody else can prepare or take a person's sandbox", async () => {
  const before = await sandboxes();
  await compose(projectId, bobRpc);
  expect(warm().size).toBe(0);
  expect(await sandboxes()).toEqual(before);
  await compose();
  await settled();
  const stolen = await bobRpc.call("orchestration.launchThread", launchPayload(projectId), 1, 30_000);
  expect(stolen.exit?._tag).toBe("Failure");
  expect(warm().size).toBe(1);
}, 60_000);

test("a sandbox prepared with old credentials is thrown away", async () => {
  await compose();
  await settled();
  const [old] = [...warm().values()];
  const { ref } = (await old!.ready)!;
  await alice.client.call(Ops.credentialsSet, { name: "LATER", value: "added-later" });
  const thread = await launch();
  expect(thread.ref).not.toBe(ref);
  expect(readFileSync(join(thread.root, "env"), "utf8")).toContain("added-later");
  await discarded();
  expect(await sandboxes()).not.toContain(ref);
  await alice.client.call(Ops.credentialsDelete, { name: "LATER" });
}, 60_000);

test("a renewed sign-in reaches a prepared sandbox and keeps it", async () => {
  await compose();
  await settled();
  const prepared = (await [...warm().values()][0]!.ready)!;
  const { organization } = await alice.client.call(Ops.accountGet, {});
  prepared.claude.expiresAt = Infinity;
  await harness.t3cloud.fleet["refreshPersonal"]({ organizationId: organization.id, userId: alice.userId });
  expect(prepared.claude.expiresAt).toBe(0);
  expect((await launch()).ref).toBe(prepared.ref);
}, 60_000);

test("a sandbox that died before its thread started is replaced", async () => {
  await compose();
  await settled();
  const [dead] = [...warm().values()];
  const { ref } = (await dead!.ready)!;
  await harness.t3cloud.services.provider.pause(LOCAL_ACCOUNT, ref);
  expect((await launch()).ref).not.toBe(ref);
  await discarded();
  expect(await sandboxes()).not.toContain(ref);
}, 60_000);

test("a sandbox nobody used is removed, and so is one of a deleted environment", async () => {
  await compose();
  await settled();
  const [key, unused] = [...warm()][0]!;
  const { ref } = (await unused.ready)!;
  harness.t3cloud.fleet["discardWarm"](key);
  await discarded();
  expect(await sandboxes()).not.toContain(ref);
  expect((await sql()`select state from sandbox where provider_ref = ${ref}`)[0].state).toBe("gone");
  const other = await readyEnvironment(alice, "other");
  const before = await sandboxes();
  await compose(other.id);
  await settled();
  await alice.client.call(Ops.environmentsDelete, { id: other.id });
  expect(await sandboxes()).toEqual(before);
}, 90_000);

test("an environment whose code moved on is built again once a day", async () => {
  await sql()`update build set created_at = now() - interval '2 days' where environment_id = ${environmentId}`;
  await launch();
  expect(await alice.client.call(Ops.buildsList, { environmentId })).toHaveLength(2);
  await launch();
  expect(await alice.client.call(Ops.buildsList, { environmentId })).toHaveLength(2);
}, 90_000);

test("T3CLOUD_PREWARM=0 turns it off", async () => {
  const { config, fleet } = harness.t3cloud;
  const { organization } = await alice.client.call(Ops.accountGet, {});
  Object.assign(config, { prewarm: false });
  await fleet.prewarm({ organizationId: organization.id, userId: alice.userId, environmentId });
  Object.assign(config, { prewarm: true });
  expect(warm().size).toBe(0);
});

test("an idle thread stays awake while its background work runs, and sleeps with only a server left running", async () => {
  const { threadId } = await launch();
  const { fleet } = harness.t3cloud;
  const idleWith = async (task: object) => {
    const awake = fleet["awake"].get(threadId)!;
    const thread = { ...awake.shell, id: threadId, projectId, title: "Busy", archivedAt: null, activeRunId: null, pendingBackgroundTasks: [task] };
    await fleet["applyShell"](awake, { kind: "thread.updated", thread });
    awake.lastActivity = 0;
    await fleet["sweep"]();
    return (await sql()`select state from sandbox where thread_id = ${threadId}`)[0].state as string;
  };
  await until(async () => fleet["awake"].get(threadId)!.activeRun, (active) => !active);
  expect(await idleWith({ taskId: "child", kind: "subagent" })).toBe("awake");
  expect(await idleWith({ taskId: "tests", kind: "command", awaited: true })).toBe("awake");
  await until(() => idleWith({ taskId: "server", kind: "command" }), (state) => state === "asleep");
}, 90_000);

test("a thread that waits for the person sleeps where its agent survives, and still asks for the answer", async () => {
  const { threadId } = await launch();
  const { fleet } = harness.t3cloud;
  const awake = fleet["awake"].get(threadId)!;
  await until(async () => awake.activeRun, (active) => !active);
  const { placement } = awake;
  const request = { id: "request", kind: "user_input", createdAt: "2026-01-01T00:00:00.000Z", blocking: true };
  const askedOn = async (sandboxProvider: "agent37" | "vercel", pendingRuntimeRequest: object | null = request) => {
    Object.assign(awake, { placement: { ...placement, sandboxProvider } });
    const thread = { ...awake.shell, id: threadId, projectId, title: "Asks", archivedAt: null, activeRunId: "run", pendingRuntimeRequest };
    await fleet["applyShell"](awake, { kind: "thread.updated", thread });
    Object.assign(awake, { placement });
    awake.lastActivity = 0;
    await fleet["sweep"]();
    return (await sql()`select s.state, t.shell from sandbox s join thread t on t.id = s.thread_id where t.id = ${threadId}`)[0];
  };
  expect(await askedOn("agent37", null)).toMatchObject({ state: "awake", shell: { pendingRuntimeRequest: null } });
  expect(await askedOn("vercel")).toMatchObject({ state: "awake", shell: { pendingRuntimeRequest: null } });
  expect(await askedOn("agent37")).toMatchObject({ state: "asleep", shell: { pendingRuntimeRequest: request } });
}, 90_000);

test("a restarted server rejoins a thread that is working, and still lets it sleep once idle", async () => {
  const { threadId, ref } = await launch();
  const { fleet: before, services } = harness.t3cloud;
  await before["detach"](threadId);
  const fleet = new Fleet(services, new ShellHub());
  const stateOf = async () => (await sql()`select state from sandbox where thread_id = ${threadId}`)[0].state as string;
  const overdue = () => sql()`update sandbox set last_activity_at = now() - interval '2 hours' where thread_id = ${threadId}`;
  await fleet.boot();
  try {
    const awake = (await until(async () => fleet["awake"].get(threadId), Boolean))!;
    await overdue();
    await fleet["finishLeftovers"]();
    expect(await stateOf()).toBe("awake");
    expect(await services.provider.state(LOCAL_ACCOUNT, ref)).toBe("running");
    await until(async () => awake.activeRun, (active) => !active);
    awake.lastActivity = 0;
    await fleet["sweep"]();
    expect(await stateOf()).toBe("asleep");
  } finally {
    await fleet.stop();
  }
}, 90_000);
