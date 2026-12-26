import { afterAll, beforeAll, expect, test } from "bun:test";
import { startingShell } from "../src/core/starting-threads.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import { decodes, launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

const SHELL = "orchestration.subscribeShell";

interface ListedThread {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly latestUserMessageAt: string | null;
}

let harness: Harness;
let alice: Member;
let bob: Member;
let token: string;
let bobToken: string;
let rpc: RawRpc;
let otherWindow: RawRpc;
let bobRpc: RawRpc;
let projectId: string;

const threadsIn = async (from: RawRpc) => {
  const { chunks } = await from.call(SHELL, {});
  decodes(SHELL, chunks[0]);
  return (chunks[0] as { snapshot: { threads: ListedThread[] } }).snapshot.threads;
};
const listed = async (threadId: string, from = rpc) => (await threadsIn(from)).filter(({ id }) => id === threadId);
const get = (path: string, bearer = token) =>
  fetch(`${harness.url}/api/orchestration/${path}`, { headers: { authorization: `Bearer ${bearer}`, "x-t3-orchestration-protocol": "2" } });

function holdNewSandboxes() {
  const { provider } = harness.t3cloud.services;
  const create = provider.create;
  const held = Promise.withResolvers<void>();
  held.promise.catch(() => undefined);
  provider.create = async (...input) => {
    await held.promise;
    return create.apply(provider, input);
  };
  return { ...held, restore: () => void (provider.create = create) };
}

function launch() {
  const threadId = crypto.randomUUID();
  return { threadId, launched: rpc.call("orchestration.launchThread", launchPayload(projectId, threadId), 1, 60_000) };
}

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open" });
  [alice, bob] = await Promise.all(["alice", "bob"].map((name) => harness.signUp(`${name}@example.com`))) as [Member, Member];
  projectId = (await readyEnvironment(alice, "app")).id;
  [token, bobToken] = (await Promise.all([pair(harness, alice), pair(harness, bob)])).map((paired) => paired.token) as [string, string];
  [rpc, otherWindow, bobRpc] = await Promise.all([openRpc(harness, token), openRpc(harness, token), openRpc(harness, bobToken)]);
}, 90_000);

afterAll(async () => {
  for (const open of [rpc, otherWindow, bobRpc]) open?.close();
  await harness?.close();
}, 60_000);

test("a thread whose sandbox could not start leaves the list", async () => {
  const sandboxes = holdNewSandboxes();
  try {
    const { threadId, launched } = launch();
    await until(() => listed(threadId), ({ length }) => length === 1);
    const watching = otherWindow.call(SHELL, {}, 3, 30_000);
    const opened = otherWindow.call("orchestration.subscribeThread", { threadId }, 1, 30_000);
    await threadsIn(otherWindow);
    sandboxes.reject(new Error("no room"));
    expect(failureTag(await launched)).toBe("EnvironmentAuthorizationError");
    expect((await watching).chunks[2]).toMatchObject({ kind: "thread.removed", threadId });
    expect(failureTag(await opened)).toBe("EnvironmentAuthorizationError");
    expect(await listed(threadId)).toEqual([]);
    expect(harness.t3cloud.fleet.starting["threads"].size).toBe(0);
  } finally {
    sandboxes.restore();
  }
}, 60_000);

test("a thread is listed while its sandbox starts, and opening it waits for the sandbox", async () => {
  const sandboxes = holdNewSandboxes();
  try {
    const watching = otherWindow.call(SHELL, {}, 3, 30_000);
    await threadsIn(otherWindow);
    const { threadId, launched } = launch();
    const update = (await watching).chunks[2] as { kind: string; thread: ListedThread };
    decodes(SHELL, update);
    expect(update).toMatchObject({ kind: "thread.updated", thread: { id: threadId, title: "test thread", status: "preparing", latestUserMessageAt: null } });
    expect(await listed(threadId)).toHaveLength(1);
    expect(await (await get("shell")).json()).toMatchObject({ threads: [{ id: threadId, title: "test thread" }] });

    const opened = otherWindow.call("orchestration.subscribeThread", { threadId, requestCompletionMarker: true }, 1, 60_000);
    const read = get(`threads/${threadId}/bounded`);
    expect(await Promise.race([opened, read, Bun.sleep(500).then(() => "waiting")])).toBe("waiting");

    expect(await threadsIn(bobRpc)).toEqual([]);
    expect(failureTag(await bobRpc.call("orchestration.subscribeThread", { threadId }))).toBe("EnvironmentAuthorizationError");
    expect((await get(`threads/${threadId}/bounded`, bobToken)).status).toBe(404);

    sandboxes.resolve();
    expect((await launched).exit).toMatchObject({ _tag: "Success" });
    expect((await opened).chunks[0]).toMatchObject({ kind: "snapshot", projection: { thread: { id: threadId, title: "test thread" } } });
    expect((await read).status).toBe(200);
    const [thread, ...others] = await until(() => listed(threadId), ([found]) => found?.status === "idle");
    expect(thread!.title).toBe("test thread");
    expect(others).toEqual([]);
    expect(harness.t3cloud.fleet.starting["threads"].size).toBe(0);
  } finally {
    sandboxes.resolve();
    sandboxes.restore();
  }
}, 90_000);

test("a launch T3 could not show is not listed", () => {
  const thread = { id: "one", organizationId: "o", ownerUserId: "u", projectId: "p", createdAt: new Date() };
  expect(startingShell(thread, launchPayload("p"))).toMatchObject({ id: "one", title: "test thread" });
  expect(startingShell(thread, { ...launchPayload("p"), modelSelection: { instanceId: "codex" } })).toBeNull();
  expect(startingShell(thread, {})).toBeNull();
});
