import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import * as Ops from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import type { Fleet, ThreadShellUpdate } from "../src/core/fleet.ts";
import { PhoneNotifications } from "../src/core/notifications.ts";
import type { Owner } from "../src/core/services.ts";
import { noticeOf } from "../src/core/thread-notice.ts";
import { startRelay, type FakeRelay } from "./fixtures/relay.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";

const base = {
  id: "t", projectId: "p", title: "Fix the login", modelSelection: { instanceId: "codex", model: "gpt-5" },
  lineage: { relationshipToParent: null }, status: "idle", activityRunStatus: null, latestRunId: null, pendingRuntimeRequest: null,
  pendingBackgroundTasks: [], archivedAt: null, deletedAt: null, settledOverride: null,
  latestVisibleMessage: { id: "m", role: "assistant", text: "the secret answer", updatedAt: "2026-12-26T10:00:00.000Z" },
  updatedAt: "2026-12-26T10:00:00.000Z",
};
const now = () => new Date().toISOString();
const running = (run: string) => ({ ...base, status: "running", activityRunStatus: "running", latestRunId: run, activeRunId: run });
const ended = (run: string, status = "completed") => ({ ...base, status, latestRunId: run, latestRunCompletedAt: now(), updatedAt: now() });
const asks = (id: string, kind = "command") => ({ ...running("r"), pendingRuntimeRequest: { id, kind, createdAt: now(), blocking: true }, updatedAt: now() });

describe("what a thread tells the phone", () => {
  const phase = (shell: Record<string, unknown>) => noticeOf(shell)?.phase ?? null;

  test("it finished, failed or needs the person", () => {
    expect(phase(ended("r1"))).toBe("completed");
    expect(phase(ended("r1", "failed"))).toBe("failed");
    expect(phase(asks("q"))).toBe("waiting_for_approval");
    expect(phase(asks("q", "user_input"))).toBe("waiting_for_input");
    expect(phase({ ...ended("r1"), pendingBackgroundTasks: [{ taskId: "sign-in", kind: "command", awaited: true, needsUserAction: true }] })).toBe("waiting_for_input");
  });

  test("nothing while it works, or when there is no news for the person", () => {
    const done = ended("r1");
    for (const shell of [
      base, running("r1"), { ...base, status: "interrupted" }, asks("q", "auth_refresh"),
      { ...done, latestRunStopRequested: true }, { ...done, latestRunQuiet: true }, { ...done, settledOverride: "settled" },
      { ...done, delegatedFrom: { threadId: "x" } }, { ...done, archivedAt: now() },
      { ...done, lineage: { relationshipToParent: "subagent" } }, { ...done, lineage: { relationshipToParent: null, sideChat: true } },
      { ...done, pendingBackgroundTasks: [{ taskId: "a", kind: "subagent" }] },
      { ...done, pendingBackgroundTasks: [{ taskId: "a", kind: "command", awaited: true }] },
      { ...done, snoozedAt: "2026-01-01T00:00:00.000Z", snoozedUntil: "2099-01-01T00:00:00.000Z" },
    ]) expect(phase(shell)).toBeNull();
    expect(phase({ ...done, pendingBackgroundTasks: [{ taskId: "dev-server", kind: "command" }] })).toBe("completed");
  });

  test("each run and each question is its own notice", () => {
    expect(noticeOf(ended("r1"))!.key).not.toBe(noticeOf(ended("r2"))!.key);
    expect(noticeOf(asks("a"))!.key).not.toBe(noticeOf(asks("b"))!.key);
  });
});

let relay: FakeRelay;
let harness: Harness;
let alice: Member;
let bob: Member;
let owner: Owner;
let bobOwner: Owner;
let environmentId: string;
let phone: PhoneNotifications;
let tell: (threadId: string, shell: Record<string, unknown>, to?: Owner) => void;
let removeThread: (threadId: string) => void;

const db = () => harness.t3cloud.services.db;
const sent = () => relay.delivered.map(({ account, state }) => [account, state?.phase ?? null]);
const quiet = () => Bun.sleep(150);

async function restart() {
  await phone?.stop();
  const shellListeners: ((update: ThreadShellUpdate) => void)[] = [];
  const goneListeners: ((threadId: string) => void)[] = [];
  const fleet = {
    onThreadShell: (listener: (update: ThreadShellUpdate) => void) => shellListeners.push(listener),
    onThreadGone: (listener: (threadId: string) => void) => goneListeners.push(listener),
  } as unknown as Fleet;
  phone = new PhoneNotifications(harness.t3cloud.services, fleet);
  Object.assign(phone.timing, { cooldown: 0, hold: 20, check: 60_000, retries: [10, 10, 10], steadyRetry: 20 });
  tell = (threadId, shell, to = owner) => shellListeners.forEach((hear) => hear({ ...to, threadId, shell: { ...shell, id: threadId } }));
  removeThread = (threadId) => goneListeners.forEach((hear) => hear(threadId));
  await phone.load();
  await phone.start();
}

async function newThread(to = owner) {
  const id = crypto.randomUUID();
  await db().insert(schema.thread).values({
    id, organizationId: to.organizationId, ownerUserId: to.userId, environmentId, projectId: environmentId, createdAt: new Date(Date.now() - 60_000),
  });
  return id;
}

async function turnOn(to = owner, account = "alice-t3") {
  await phone.turnOn(to, `${account}@example.com`);
  relay.approve(relay.latest(), account);
  await phone.checkRequests();
  expect((await phone.get(to)).status).toBe("on");
}

beforeAll(async () => {
  relay = startRelay();
  harness = await startHarness({ T3CLOUD_T3_CONNECT_URL: relay.url, T3CLOUD_SIGNUP: "open" });
  await harness.t3cloud.notifications.stop();
  [alice, bob] = await Promise.all([harness.signUp("alice@example.com"), harness.signUp("bob@example.com")]);
  const organization = async (member: Member) => (await member.client.call(Ops.accountGet, {})).organization.id;
  owner = { organizationId: await organization(alice), userId: alice.userId };
  bobOwner = { organizationId: await organization(bob), userId: bob.userId };
  environmentId = (await alice.client.call(Ops.environmentsGet, { id: "default" })).id;
}, 60_000);

afterAll(async () => {
  await phone?.stop();
  await harness?.close();
  relay?.stop();
}, 60_000);

beforeEach(async () => {
  await phone?.stop();
  await db().delete(schema.phoneLink);
  relay.requests.clear();
  relay.delivered.length = relay.failures.length = relay.attempts.length = 0;
  for (const account of ["alice-t3", "bob-t3"]) relay.unlink(account);
  await restart();
});

describe("turning notifications on", () => {
  test("nothing reaches T3 Connect until the person asks", async () => {
    tell(await newThread(), ended("r1"));
    await quiet();
    expect(relay.attempts).toEqual([]);
    expect(await phone.get(owner)).toEqual({ status: "off", sentTo: null, code: null, expiresAt: null, problem: null });
  });

  test("it asks for notices only, shows the code T3 Code shows, and connects once approved", async () => {
    const asked = await phone.turnOn(owner, "alice@t3.example");
    const request = relay.latest();
    expect(asked).toMatchObject({ status: "asking", sentTo: "a***@t3.example", code: relay.codeOf(request), problem: null });
    expect(request.proof).toMatchObject({ address: "alice@t3.example", managedTunnelsEnabled: false, reported: { hostName: "127.0.0.1 (t3cloud)" } });
    await phone.checkRequests();
    expect((await phone.get(owner)).status).toBe("asking");
    relay.approve(request, "alice-t3");
    await phone.checkRequests();
    expect(await phone.get(owner)).toEqual({ status: "on", sentTo: "a***@t3.example", code: null, expiresAt: null, problem: null });
    expect(await phone.test(owner)).toEqual({ phones: 1 });
    expect(relay.delivered).toMatchObject([{ account: "alice-t3", state: { threadTitle: "Test notification", phase: "completed" } }]);
  });

  test("the key, the credential and the email never sit in the database in the clear", async () => {
    await turnOn();
    const rows = JSON.stringify(await db().select().from(schema.phoneLink));
    for (const secret of ["PRIVATE KEY", "cred_", "alice-t3@"]) expect(rows).not.toContain(secret);
  });

  test("a rejected, expired or lost request says so, and asking again works", async () => {
    await phone.turnOn(owner, "alice@t3.example");
    relay.latest().status = "rejected";
    await phone.checkRequests();
    expect(await phone.get(owner)).toMatchObject({ status: "failed", code: null, problem: expect.stringContaining("rejected") });
    await phone.turnOn(owner, "alice@t3.example");
    relay.requests.clear();
    await phone.checkRequests();
    expect(await phone.get(owner)).toMatchObject({ status: "failed", problem: expect.stringContaining("expired") });
    await turnOn();
  });

  test("T3 Connect being down keeps the request open", async () => {
    await phone.turnOn(owner, "alice@t3.example");
    relay.failures.push({ status: 503, body: {} }, { status: 429, body: { code: "host_request_rate_limited" } });
    await phone.checkRequests();
    await phone.checkRequests();
    expect(await phone.get(owner)).toMatchObject({ status: "asking" });
  });

  test("an approval after turning it off connects nothing", async () => {
    await phone.turnOn(owner, "alice@t3.example");
    const request = relay.latest();
    await phone.turnOff(owner);
    expect(request.status).toBe("cancelled");
    relay.approve(request, "alice-t3");
    await phone.checkRequests();
    expect((await phone.get(owner)).status).toBe("off");
  });

  test("a refused email and a relay that is away are clear errors", async () => {
    await expect(phone.turnOn(owner, "a@refused.example")).rejects.toMatchObject({ code: "invalid_input" });
    relay.failures.push({ status: 502, body: {} });
    await expect(phone.turnOn(owner, "alice@t3.example")).rejects.toMatchObject({ code: "provider_error" });
    await expect(phone.test(owner)).rejects.toMatchObject({ code: "precondition_failed" });
    expect((await phone.get(owner)).status).toBe("off");
  });

  test("the same T3 account cannot hold two people's connections", async () => {
    await turnOn(owner, "alice-t3");
    await phone.turnOn(bobOwner, "alice-t3@example.com");
    relay.approve(relay.latest(), "alice-t3");
    await phone.checkRequests();
    expect(await phone.get(bobOwner)).toMatchObject({ status: "failed", problem: expect.stringContaining("This T3 account already has a connection") });
  });
});

describe("sending notices", () => {
  test("a finished run sends its title and state once, and never a message", async () => {
    await turnOn();
    const thread = await newThread();
    tell(thread, running("r1"));
    const shell = ended("r1");
    tell(thread, shell);
    tell(thread, { ...shell, updatedAt: now() });
    await until(async () => sent(), (all) => all.length === 1);
    tell(thread, { ...shell, updatedAt: now() });
    await quiet();
    const environment = phone.connect.environmentId;
    expect(relay.delivered).toEqual([{
      account: "alice-t3", threadId: thread,
      state: {
        environmentId: environment, threadId: thread, projectTitle: "default", threadTitle: "Fix the login", phase: "completed", headline: "Agent finished",
        detail: "Open the thread to review the result.", modelTitle: "gpt-5", updatedAt: expect.any(String), deepLink: `/threads/${environment}/${thread}`,
      } as never,
    }]);
    expect(JSON.stringify(relay.delivered)).not.toContain("secret answer");
  });

  test("a restart does not send it again, and sends what was not sent", async () => {
    await turnOn();
    const [told, untold] = [await newThread(), await newThread()];
    const shell = ended("r1");
    tell(told, shell);
    await until(async () => sent(), (all) => all.length === 1);
    relay.failures.push({ status: 503, body: {} });
    Object.assign(phone.timing, { retries: [60_000] });
    tell(untold, ended("r9", "failed"));
    await until(async () => (await db().select().from(schema.phoneNotice).where(eq(schema.phoneNotice.threadId, untold))).length, (rows) => rows === 1);
    await phone.settled();
    await restart();
    tell(told, shell);
    await until(async () => sent(), (all) => all.length === 2);
    await quiet();
    expect(sent()).toEqual([["alice-t3", "completed"], ["alice-t3", "failed"]]);
  });

  test("a lost answer is asked again without a second notice", async () => {
    await turnOn();
    relay.failures.push({ status: 502, body: {}, afterApplying: true });
    tell(await newThread(), ended("r1"));
    await until(async () => relay.attempts.filter((path) => path.endsWith("agent-activity")).length, (tries) => tries === 2);
    await until(async () => (await db().select().from(schema.phoneNotice))[0]?.unsent, (unsent) => unsent === null);
    expect(sent()).toEqual([["alice-t3", "completed"]]);
  });

  test("a question, its answer, the next question and the end each count once", async () => {
    await turnOn();
    const thread = await newThread();
    const steps: [Record<string, unknown>, string | null][] = [
      [asks("a"), "waiting_for_approval"], [running("r"), null], [asks("b", "user_input"), "waiting_for_input"], [ended("r"), "completed"], [running("s"), null], [ended("s"), "completed"],
    ];
    for (const [index, [shell]] of steps.entries()) {
      tell(thread, shell);
      await until(async () => sent(), (all) => all.length === index + 1);
    }
    expect(sent().map(([, phase]) => phase)).toEqual(steps.map(([, phase]) => phase));
  });

  test("a run that goes on within the hold sends nothing", async () => {
    await turnOn();
    const thread = await newThread();
    tell(thread, ended("r1"));
    tell(thread, running("r2"));
    await quiet();
    expect(sent()).toEqual([]);
  });

  test("what ended before notifications were on, or before the thread came here, is not news", async () => {
    const [old, moved] = [await newThread(), await newThread()];
    const shell = ended("r1");
    await Bun.sleep(5);
    await turnOn();
    const late = ended("r2");
    await db().update(schema.thread).set({ createdAt: new Date(Date.now() + 1000) }).where(eq(schema.thread.id, moved));
    tell(old, shell);
    tell(moved, late);
    await quiet();
    expect(sent()).toEqual([]);
  });

  test("a limit pauses every notice, then sends them", async () => {
    await turnOn();
    relay.failures.push({ status: 429, body: { code: "agent_activity_publish_rate_limited", retryAfterSeconds: 1 } });
    tell(await newThread(), ended("r1"));
    await until(async () => relay.failures.length, (left) => left === 0);
    await phone.settled();
    tell(await newThread(), ended("r2"));
    await quiet();
    expect(sent()).toEqual([]);
    await until(async () => sent(), (all) => all.length === 2, 5_000);
  });

  test("removing t3cloud in T3 Connect stops the notices and says so", async () => {
    await turnOn();
    relay.unlink("alice-t3");
    tell(await newThread(), ended("r1"));
    await until(() => phone.get(owner), ({ status }) => status === "failed");
    const tries = relay.attempts.length;
    tell(await newThread(), ended("r2"));
    await quiet();
    expect(relay.attempts.length).toBe(tries);
    await turnOn();
  });

  test("a late refusal of the old connection does not end a new request", async () => {
    await turnOn();
    relay.failures.push({
      status: 401, body: { code: "auth_invalid", reason: "not_authorized" },
      meanwhile: async () => {
        await phone.turnOff(owner);
        await phone.turnOn(owner, "alice@t3.example");
      },
    });
    tell(await newThread(), ended("r1"));
    await until(() => phone.get(owner), ({ status }) => status === "asking");
    await phone.settled();
    expect(await phone.get(owner)).toMatchObject({ status: "asking", problem: null });
  });

  test("turning it off sends nothing more, and on again starts fresh with the same key", async () => {
    await turnOn();
    const key = relay.latest().publicKey;
    await phone.turnOff(owner);
    tell(await newThread(), ended("r1"));
    await quiet();
    expect(sent()).toEqual([]);
    await turnOn();
    expect(relay.latest().publicKey).toBe(key);
  });

  test("a deleted thread clears a question the phone still shows", async () => {
    await turnOn();
    const thread = await newThread();
    tell(thread, asks("a"));
    await until(async () => sent(), (all) => all.length === 1);
    await db().delete(schema.thread).where(eq(schema.thread.id, thread));
    removeThread(thread);
    await until(async () => sent(), (all) => all.length === 2);
    await phone.settled();
    expect(sent()).toEqual([["alice-t3", "waiting_for_approval"], ["alice-t3", null]]);
    expect(await db().select().from(schema.phoneNotice)).toEqual([]);
  });

  test("each person's notices go to their own account, and someone who left gets none", async () => {
    await turnOn();
    await turnOn(bobOwner, "bob-t3");
    expect(new Set([...relay.requests.values()].map(({ publicKey }) => publicKey)).size).toBe(2);
    tell(await newThread(), ended("r1"));
    await until(async () => sent(), (all) => all.length === 1);
    tell(await newThread(bobOwner), ended("r2"), bobOwner);
    await until(async () => sent(), (all) => all.length === 2);
    expect(sent()).toEqual([["alice-t3", "completed"], ["bob-t3", "completed"]]);
    const [membership] = await db().delete(schema.member).where(eq(schema.member.userId, bob.userId)).returning();
    tell(await newThread(bobOwner), ended("r3"), bobOwner);
    await until(() => phone.get(bobOwner), ({ status }) => status === "off");
    expect(sent()).toHaveLength(2);
    await db().insert(schema.member).values(membership!);
  });
});

