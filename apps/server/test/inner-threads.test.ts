import { afterAll, beforeAll, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Ops from "@t3cloud/contract";
import { threadOfAttachment } from "../src/gateway/assets.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

const SUBSCRIBE = "orchestration.subscribeThread";
const SAID = "count the purple elephants";
const SUBAGENT = "thread:subagent:0123456789abcdef";
const DELEGATED = "thread:delegated-task:mcp%3Acall%3A1";

let harness: Harness;
let alice: Member;
let bob: Member;
let aliceToken: string;
let bobToken: string;
let aliceRpc: RawRpc;
let bobRpc: RawRpc;
let outer: string;
let bobOuter: string;

const sql = () => harness.t3cloud.services.db.$client;
const stateOf = async (threadId: string) => (await sql()`select state from sandbox where thread_id = ${threadId}`)[0]?.state as string;
const get = (token: string, threadId: string, route: string) =>
  fetch(`${harness.url}/api/orchestration/threads/${encodeURIComponent(threadId)}${route}`, {
    headers: { authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2" },
  });
const read = (rpc: RawRpc, threadId: string) =>
  rpc.call(SUBSCRIBE, { threadId, requestCompletionMarker: true, acceptBoundedSnapshot: true }, 1, 60_000);

async function launch(rpc: RawRpc, member: Member, name: string) {
  const projectId = (await readyEnvironment(member, name)).id;
  const threadId = crypto.randomUUID();
  const launched = await rpc.call("orchestration.launchThread", launchPayload(projectId, threadId), 1, 60_000);
  expect(launched.exit).toMatchObject({ _tag: "Success" });
  return threadId;
}

async function createInside(sandboxThreadId: string, threadId: string) {
  const client = await harness.t3cloud.fleet.clientFor(sandboxThreadId);
  const { thread } = (await Effect.runPromise(
    client["orchestration.getThreadProjection"]!({ threadId: sandboxThreadId }) as Effect.Effect<unknown, unknown>,
  )) as { thread: Record<string, unknown> };
  const { projectId, modelSelection, runtimeMode, interactionMode, branch, worktreePath } = thread;
  await Effect.runPromise(client["orchestration.dispatchCommand"]!({
    type: "thread.create", commandId: crypto.randomUUID(), threadId, title: threadId, createdBy: "agent", creationSource: "provider",
    projectId, modelSelection, runtimeMode, interactionMode, branch, worktreePath,
  }) as Effect.Effect<unknown, unknown>);
  await until(
    async () => (await sql()`select id from inner_thread where id = ${threadId} and sandbox_thread_id = ${sandboxThreadId}`).length,
    (count) => count === 1,
  );
}

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open" });
  alice = await harness.signUp("alice@example.com");
  bob = await harness.signUp("bob@example.com");
  aliceToken = (await pair(harness, alice)).token;
  bobToken = (await pair(harness, bob)).token;
  aliceRpc = await openRpc(harness, aliceToken);
  bobRpc = await openRpc(harness, bobToken);
  [outer, bobOuter] = await Promise.all([launch(aliceRpc, alice, "alice-app"), launch(bobRpc, bob, "bob-app")]);
  await createInside(outer, SUBAGENT);
  await createInside(outer, DELEGATED);
}, 120_000);

afterAll(async () => {
  aliceRpc?.close();
  bobRpc?.close();
  await harness?.close();
}, 60_000);

test("a subagent's thread opens and takes messages in its parent's sandbox", async () => {
  const sent = await aliceRpc.call("orchestration.dispatchCommand", {
    type: "message.dispatch", commandId: crypto.randomUUID(), threadId: SUBAGENT, messageId: crypto.randomUUID(), text: SAID, attachments: [],
    createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" },
  }, 1, 60_000);
  expect(sent.exit).toMatchObject({ _tag: "Success" });
  const [snapshot] = (await read(aliceRpc, SUBAGENT)).chunks;
  expect(snapshot).toMatchObject({ kind: "snapshot", projection: { thread: { id: SUBAGENT } } });
  expect(JSON.stringify(snapshot)).toContain(SAID);
  expect(JSON.stringify((await read(aliceRpc, outer)).chunks)).not.toContain(SAID);
  for (const route of ["", "/bounded", "/transcript"]) {
    const response = await get(aliceToken, SUBAGENT, route);
    expect({ route, status: response.status }).toEqual({ route, status: 200 });
    expect(await response.text()).toContain(SAID);
  }
});

test("a delegated task's thread, whose id holds escaped characters, opens the same way", async () => {
  expect((await read(aliceRpc, DELEGATED)).chunks[0]).toMatchObject({ projection: { thread: { id: DELEGATED } } });
  expect((await get(aliceToken, DELEGATED, "/bounded")).status).toBe(200);
});

test("a subagent's thread stays out of the sidebar", async () => {
  const response = await fetch(`${harness.url}/api/orchestration/shell`, {
    headers: { authorization: `Bearer ${aliceToken}`, "x-t3-orchestration-protocol": "2" },
  });
  const { threads } = (await response.json()) as { threads: { id: string }[] };
  expect(threads.map(({ id }) => id)).toEqual([outer]);
});

test("a file of a subagent's thread is served from its parent's sandbox", async () => {
  const { worktreePath } = (await sql()`select shell->>'worktreePath' as "worktreePath" from thread where id = ${outer}`)[0] as { worktreePath: string };
  await Bun.write(`${worktreePath}/elephant.html`, SAID);
  const reply = await aliceRpc.call("assets.createUrl", { resource: { _tag: "workspace-file", threadId: SUBAGENT, path: "elephant.html" } }, 1, 30_000);
  expect(reply.exit).toMatchObject({ _tag: "Success" });
  const { relativeUrl } = reply.exit!.value as { relativeUrl: string };
  expect(await (await fetch(`${harness.url}${relativeUrl}`)).text()).toContain(SAID);
});

test("an attachment names the subagent's thread it belongs to", () => {
  const file = crypto.randomUUID();
  expect(threadOfAttachment(`thread-subagent-0123456789abcdef-${file}`)).toBe(SUBAGENT);
  expect(threadOfAttachment(`thread-import-${"a".repeat(32)}-${file}`)).toBe(`thread:import:${"a".repeat(32)}`);
});

test("nobody else reaches a subagent's thread, and the same id in two sandboxes opens each person's own", async () => {
  expect(failureTag(await read(bobRpc, SUBAGENT))).toBe("EnvironmentAuthorizationError");
  expect(failureTag(await bobRpc.call("orchestration.getThreadProjection", { threadId: SUBAGENT }))).toBe("EnvironmentAuthorizationError");
  expect(failureTag(await bobRpc.call("assets.createUrl", { resource: { _tag: "workspace-file", threadId: SUBAGENT, path: "elephant.html" } })))
    .toBe("EnvironmentAuthorizationError");
  for (const route of ["", "/bounded", "/history", "/transcript"]) expect((await get(bobToken, SUBAGENT, route)).status).toBe(404);

  await createInside(bobOuter, SUBAGENT);
  const bobs = JSON.stringify((await read(bobRpc, SUBAGENT)).chunks);
  expect(bobs).toContain(SUBAGENT);
  expect(bobs).not.toContain(SAID);
  expect(JSON.stringify((await read(aliceRpc, SUBAGENT)).chunks)).toContain(SAID);
});

test("a sandbox that names another person's thread as its own opens nothing of theirs", async () => {
  await sql()`insert into inner_thread (id, sandbox_thread_id) values (${outer}, ${bobOuter})`;
  expect(failureTag(await read(bobRpc, outer))).toBe("EnvironmentAuthorizationError");
  expect((await get(bobToken, outer, "/bounded")).status).toBe(404);
  expect((await read(aliceRpc, outer)).chunks[0]).toMatchObject({ projection: { thread: { id: outer } } });
});

test("marking a subagent's thread as read wakes nothing, opening it wakes its parent's sandbox", async () => {
  await alice.client.call(Ops.threadsSleep, { id: outer });
  const visit = { type: "thread.visit", commandId: crypto.randomUUID(), threadId: SUBAGENT, visitedAt: new Date().toISOString() };
  expect((await aliceRpc.call("orchestration.dispatchCommand", visit)).exit).toMatchObject({ _tag: "Success" });
  expect(await stateOf(outer)).toBe("asleep");
  expect(JSON.stringify((await read(aliceRpc, SUBAGENT)).chunks)).toContain(SAID);
  expect(await stateOf(outer)).toBe("awake");
}, 90_000);

test("deleting a thread forgets the subagents in its sandbox", async () => {
  await alice.client.call(Ops.threadsDelete, { id: outer });
  expect(await sql()`select id from inner_thread where sandbox_thread_id = ${outer}`).toHaveLength(0);
  expect(failureTag(await read(aliceRpc, SUBAGENT))).toBe("EnvironmentAuthorizationError");
}, 60_000);
