import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import payloads from "./fixtures/t3-payloads.json" with { type: "json" };
import { METHODS } from "../src/gateway/rpc.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import type { RawRpc } from "./rpc.ts";
import { decodes, launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

const SUBSCRIBE = "orchestration.subscribeThread";
const SAID = "remember the purple elephant";

interface Snapshot {
  readonly kind: string;
  readonly snapshotSequence: number;
  readonly eventLogId?: string;
  readonly projection: { readonly visibleTurnItems: unknown[] };
}

let harness: Harness;
let alice: Member;
let token: string;
let rpc: RawRpc;
let projectId: string;

const sql = () => harness.t3cloud.services.db.$client;
const stateOf = async (threadId: string) => (await sql()`select state from sandbox where thread_id = ${threadId}`)[0]?.state as string;
const saved = async (threadId: string) => (await sql()`select * from conversation where thread_id = ${threadId}`)[0];
const sleep = (id: string) => alice.client.call(Ops.threadsSleep, { id });
const kinds = (chunks: unknown[]) => (chunks as Snapshot[]).map(({ kind }) => kind);
const get = (threadId: string, route: string) =>
  fetch(`${harness.url}/api/orchestration/threads/${threadId}${route}`, {
    headers: { authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2" },
  });
const say = (threadId: string, text: string) =>
  rpc.call("orchestration.dispatchCommand", {
    type: "message.dispatch", commandId: crypto.randomUUID(), threadId, messageId: crypto.randomUUID(), text, attachments: [],
    createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" },
  }, 1, 60_000);

const launch = async () => {
  const threadId = crypto.randomUUID();
  const launched = await rpc.call("orchestration.launchThread", { ...launchPayload(projectId, threadId), initialMessage: { text: SAID, attachments: [] } }, 1, 60_000);
  expect(launched.exit).toMatchObject({ _tag: "Success" });
  const { worktreePath } = (launched.exit!.value as { projection: { thread: { worktreePath: string } } }).projection.thread;
  const awake = await until(async () => harness.t3cloud.fleet["awake"].get(threadId), (found) => found?.stored != null);
  await until(async () => awake!.activeRun, (running) => !running, 60_000);
  return { threadId, worktreePath };
};

beforeAll(async () => {
  harness = await startHarness();
  alice = await harness.signUp("alice@example.com");
  projectId = (await readyEnvironment(alice, "app")).id;
  token = (await pair(harness, alice)).token;
  rpc = await openRpc(harness, token);
}, 90_000);

afterAll(async () => {
  rpc?.close();
  await harness?.close();
}, 60_000);

test("what a sleeping thread answers by itself fits T3's schemas", () => {
  for (const [tag, { whileAsleep }] of Object.entries(METHODS)) if (typeof whileAsleep === "object") decodes(tag, whileAsleep.answer);
});

test("a sleeping thread is read from the server, and opening it wakes nothing", async () => {
  const { threadId, worktreePath } = await launch();
  await rpc.call("review.getDiffPreview", { cwd: worktreePath, metadataOnly: true, sourceKind: "branch-range" }, 1, 30_000);
  await sleep(threadId);
  const row = await saved(threadId);
  expect(row.sequence).toBeGreaterThan(0);
  expect(Buffer.from(row.recent).includes("purple")).toBe(false);

  const opened = await rpc.call(SUBSCRIBE, { threadId, requestCompletionMarker: true, acceptBoundedSnapshot: true }, 2);
  expect(kinds(opened.chunks)).toEqual(["snapshot", "synchronized"]);
  for (const item of opened.chunks) decodes(SUBSCRIBE, item);
  const [snapshot, { eventLogId }] = opened.chunks as [Snapshot, Snapshot];
  expect(JSON.stringify(snapshot.projection.visibleTurnItems)).toContain(SAID);

  const upToDate = await rpc.call(SUBSCRIBE, { threadId, requestCompletionMarker: true, afterSequence: snapshot.snapshotSequence, eventLogId }, 1);
  expect(kinds(upToDate.chunks)).toEqual(["synchronized"]);
  const otherLog = await rpc.call(SUBSCRIBE, { threadId, requestCompletionMarker: true, afterSequence: snapshot.snapshotSequence, eventLogId: "another" }, 2);
  expect(kinds(otherLog.chunks)).toEqual(["snapshot", "synchronized"]);

  const projection = await rpc.call("orchestration.getThreadProjection", { threadId });
  decodes("orchestration.getThreadProjection", projection.exit!.value);
  expect(JSON.stringify(projection.exit!.value)).toContain(SAID);

  for (const route of ["", "/bounded", "/transcript"]) {
    const response = await get(threadId, route);
    expect({ route, status: response.status }).toEqual({ route, status: 200 });
    expect(await response.text()).toContain(SAID);
  }

  const visitedAt = new Date(Date.now() + 60_000).toISOString();
  const visit = await rpc.call("orchestration.dispatchCommand", { type: "thread.visit", commandId: crypto.randomUUID(), threadId, visitedAt });
  decodes("orchestration.dispatchCommand", visit.exit!.value);
  for (const [tag, payload] of [
    ["preview.list", { threadId }],
    ["server.refreshProviders", { cwd: worktreePath }],
    ["vcs.refreshBranch", { cwd: worktreePath }],
    ["review.getDiffPreview", { cwd: worktreePath, metadataOnly: true, sourceKind: "branch-range" }],
  ] as const) {
    const reply = await rpc.call(tag, payload);
    expect({ tag, result: reply.exit?._tag }).toEqual({ tag, result: "Success" });
    decodes(tag, reply.exit!.value);
  }
  for (const tag of ["subscribeWorktreeSetup", "orchestration.subscribePromptSuggestion", "subscribeHtmlPreviewTheme"])
    expect(await rpc.call(tag, { ...(payloads as Record<string, object>)[tag], threadId }, 1, 500).catch(() => "quiet")).toBe("quiet");
  expect(await stateOf(threadId)).toBe("asleep");

  await alice.client.call(Ops.threadsWake, { id: threadId });
  const shell = await until(
    async () => harness.t3cloud.fleet["awake"].get(threadId)?.shell,
    (found) => found?.lastVisitedAt === visitedAt,
  );
  expect(shell).toMatchObject({ lastVisitedAt: visitedAt });
}, 120_000);

test("a thread put to sleep while its conversation is being saved keeps it", async () => {
  const { threadId } = await launch();
  const { fleet } = harness.t3cloud;
  const awake = fleet["awake"].get(threadId)!;
  await fleet["saveConversation"](awake);
  await sql()`delete from conversation where thread_id = ${threadId}`;
  awake.unsaved = true;
  void fleet["saveConversation"](awake);
  await sleep(threadId);
  expect(await saved(threadId)).toBeDefined();
}, 120_000);

test("a thread used while its conversation is being saved doesn't fall asleep", async () => {
  const { threadId } = await launch();
  const { fleet } = harness.t3cloud;
  const awake = fleet["awake"].get(threadId)!;
  const saving = spyOn(fleet.conversations, "save").mockImplementation(async () => {
    expect((await say(threadId, "one more thing")).exit?._tag).toBe("Success");
    return true;
  });
  awake.unsaved = true;
  await fleet.sleep(threadId, "idle");
  expect(saving).toHaveBeenCalled();
  saving.mockRestore();
  expect(fleet["awake"].get(threadId)).toBe(awake);
  expect(await stateOf(threadId)).toBe("awake");
  await until(async () => fleet["awake"].get(threadId)?.activeRun, (running) => running === false, 60_000);
  await fleet.sleep(threadId, "idle");
  expect(await stateOf(threadId)).toBe("asleep");
}, 120_000);

test("a conversation whose older part can't be read keeps the newest messages", async () => {
  const { threadId } = await launch();
  const { fleet } = harness.t3cloud;
  const { conversations } = fleet;
  const awake = fleet["awake"].get(threadId)!;
  await fleet["saveConversation"](awake);
  const inTheBackground = spyOn(fleet as unknown as { saveConversation: () => Promise<void> }, "saveConversation").mockResolvedValue();
  await awake.saving;
  expect(await conversations.save(awake)).toBe(true);
  const saved = (await conversations.read(threadId, "recent"))!;
  const recent = spyOn(conversations as unknown as { recentOf: () => Promise<unknown> }, "recentOf").mockResolvedValue({
    eventLogId: saved.eventLogId,
    snapshot: { ...saved.snapshot, snapshotSequence: saved.snapshot.snapshotSequence + 1, hasMoreHistory: true },
  });
  const complete = spyOn(conversations as unknown as { completeOf: () => Promise<never> }, "completeOf").mockRejectedValue(new Error("too slow"));
  const before = await conversations.read(threadId, "complete");
  expect(before?.upToDate).toBe(true);
  expect(await conversations.save(awake)).toBe(false);
  expect(await conversations.sequenceOf(threadId)).toBe(before!.snapshot.snapshotSequence + 1);
  expect((await conversations.read(threadId, "recent"))?.upToDate).toBe(true);
  expect(await conversations.read(threadId, "complete")).toMatchObject({ upToDate: false, snapshot: { snapshotSequence: before!.snapshot.snapshotSequence } });
  complete.mockRestore();
  const newer = { ...saved.snapshot, snapshotSequence: saved.snapshot.snapshotSequence + 1 };
  const again = spyOn(conversations as unknown as { completeOf: () => Promise<unknown> }, "completeOf").mockResolvedValue(newer);
  expect(await conversations.save(awake)).toBe(true);
  expect((await conversations.read(threadId, "complete"))?.upToDate).toBe(true);
  for (const mock of [again, recent, inTheBackground]) mock.mockRestore();
}, 120_000);

test("a reader of a sleeping thread hears what happens once it wakes", async () => {
  const { threadId } = await launch();
  await sleep(threadId);
  const followed = rpc.call(SUBSCRIBE, { threadId, requestCompletionMarker: true, acceptBoundedSnapshot: true }, 4, 90_000);
  await until(async () => harness.t3cloud.fleet.waitingOn(threadId), (waiting) => waiting === 1);
  expect(await stateOf(threadId)).toBe("asleep");
  expect((await say(threadId, "and the green giraffe")).exit?._tag).toBe("Success");
  const { chunks } = await followed;
  expect(kinds(chunks).slice(0, 2)).toEqual(["snapshot", "synchronized"]);
  expect(JSON.stringify(chunks.slice(0, 2))).not.toContain("green giraffe");
  await until(async () => (await get(threadId, "/transcript")).text(), (text) => text.includes("green giraffe"));
}, 120_000);

test("a conversation is saved when its run ends, outlives the sandbox, and goes with the thread", async () => {
  const { threadId } = await launch();
  await until(() => saved(threadId), Boolean);
  await harness.t3cloud.fleet["detach"](threadId);
  await sql()`update sandbox set state = 'gone' where thread_id = ${threadId}`;
  const opened = await rpc.call(SUBSCRIBE, { threadId, requestCompletionMarker: true }, 2);
  expect(JSON.stringify(opened.chunks[0])).toContain(SAID);
  expect((await get(threadId, "/bounded")).status).toBe(200);
  const refused = await say(threadId, "are you there?");
  expect(JSON.stringify(refused.exit)).toContain("sandbox is gone");
  await alice.client.call(Ops.threadsDelete, { id: threadId });
  expect(await saved(threadId)).toBeUndefined();
  expect((await get(threadId, "/bounded")).status).toBe(404);
}, 120_000);
