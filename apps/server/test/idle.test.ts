import { afterAll, beforeAll, expect, test } from "bun:test";
import { Fleet } from "../src/core/fleet.ts";
import { ShellHub } from "../src/core/shell.ts";
import { LOCAL_ACCOUNT } from "../src/sandbox/provider.ts";
import { startHarness, until, type Harness } from "./harness.ts";
import type { RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

let harness: Harness;
let rpc: RawRpc;
let projectId: string;

const sql = () => harness.t3cloud.services.db.$client;
const heardFrom = (threadId: string, fleet = harness.t3cloud.fleet) =>
  until(async () => fleet["awake"].get(threadId), (awake) => awake?.shell?.branch != null).then((awake) => awake!);
const launch = async () => {
  const threadId = crypto.randomUUID();
  const { exit } = await rpc.call("orchestration.launchThread", launchPayload(projectId, threadId), 1, 60_000);
  expect(exit?._tag).toBe("Success");
  const [{ provider_ref: ref }] = await sql()`select provider_ref from sandbox where thread_id = ${threadId}`;
  return { threadId, ref: ref as string };
};

beforeAll(async () => {
  harness = await startHarness();
  const alice = await harness.signUp("alice@example.com");
  projectId = (await readyEnvironment(alice, "app")).id;
  rpc = await openRpc(harness, (await pair(harness, alice)).token);
}, 90_000);

afterAll(async () => {
  rpc?.close();
  await harness?.close();
}, 60_000);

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
  await heardFrom(threadId);
  expect(await idleWith({ taskId: "child", kind: "subagent" })).toBe("awake");
  expect(await idleWith({ taskId: "tests", kind: "command", awaited: true })).toBe("awake");
  await until(() => idleWith({ taskId: "server", kind: "command" }), (state) => state === "asleep");
}, 90_000);

test("a thread that waits for the person sleeps where its agent survives, and still asks for the answer", async () => {
  const { threadId } = await launch();
  const { fleet } = harness.t3cloud;
  const awake = await heardFrom(threadId);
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
  expect(await until(() => askedOn("agent37"), ({ state }) => state === "asleep")).toMatchObject({ state: "asleep", shell: { pendingRuntimeRequest: request } });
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
    await heardFrom(threadId, fleet);
    await until(async () => {
      awake.lastActivity = 0;
      await fleet["sweep"]();
      return stateOf();
    }, (state) => state === "asleep");
  } finally {
    await fleet.stop();
  }
}, 90_000);
