import { afterAll, beforeAll, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { cloneLocally, connectGitHub } from "./fixtures/github.ts";
import { link, type Linked } from "./fixtures/link.ts";
import { startHarness, type Harness, type Member } from "./harness.ts";
import { socketUrl } from "../src/sandbox/endpoint.ts";
import { RawRpc } from "./rpc.ts";
import { launchPayload, openRpc, pair, readyEnvironment } from "./t3.ts";

const ON_LAPTOP = "laptop-thread";
const LAPTOP = "0d0b3a5e-1111-4222-8333-444455556666";

let harness: Harness;
let alice: Member;
let gateway: RawRpc;
let laptop: RawRpc;
let laptopCheckout: string;
let projectId: string;
let linked: Linked;

type Project = { id: string; title: string; repositoryIdentity: { canonicalKey: string } | null };
type Thread = { id: string; projectId: string; title: string };

const shellOf = async (rpc: RawRpc) =>
  (await rpc.call("orchestration.subscribeShell", {})).chunks[0] as { snapshot: { projects: Project[]; threads: Thread[] } };
const inSandbox = async (threadId: string, command: string) => {
  const { exitCode, stdout, stderr } = await (await harness.t3cloud.fleet.workshop(threadId)).run(command);
  if (exitCode !== 0) throw new Error(stderr || `exit code ${exitCode}`);
  return stdout.trim();
};
const checkoutOf = (threadId: string) =>
  inSandbox(threadId, `dirname "$(find "$PWD/t" -name .git -not -path '*/node_modules/*' | head -1)"`);

const bundleOf = async (handoffId: string) => {
  const ref = (name: string) => `refs/t3code/handoff/${handoffId}/${name}`;
  const file = `/tmp/${handoffId}.bundle`;
  const [tip, snapshot, base64] = (await inSandbox(ON_LAPTOP, `set -e; dir=$(mktemp -d); cd "$dir"; git clone -q "${laptopCheckout}" . 2>/dev/null
base=$(git rev-list --max-parents=0 HEAD); git checkout -q -b carried "$base"; echo committed > committed.txt; git add .; git commit -qm carried; tip=$(git rev-parse HEAD)
echo loose > loose.txt; git add .; snapshot=$(git commit-tree "$(git write-tree)" -p "$tip" -m snapshot)
git update-ref ${ref("snapshot")} "$snapshot"; git bundle create -q ${file} ${ref("snapshot")} --not "$base"
echo "$tip"; echo "$snapshot"; base64 < ${file} | tr -d '\\n'; rm -rf "$dir" ${file}`)).split("\n") as [string, string, string];
  return { tip, snapshot, bytes: Buffer.from(base64, "base64") };
};

const upload = async (through: Linked, bytes: Uint8Array<ArrayBuffer>, announced = bytes.byteLength) => {
  const { value } = await through.call("t3_attachment_prepare_upload", { upload: { type: "file", name: "work", mimeType: "application/x-git-bundle", sizeBytes: announced } });
  const response = await fetch(`${harness.url}${value.relativeUrl}`, { method: "POST", body: bytes });
  return { attachmentId: value.attachmentId as string, url: `${harness.url}${value.relativeUrl}`, status: response.status };
};

const importArgs = (handoffId: string, extra: Record<string, unknown> = {}) => ({
  source: { environmentId: LAPTOP, threadId: "t", handoffId },
  projectId, title: "moved by hand", modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "default", messages: [{ role: "user", text: "hello from my laptop", createdAt: "2026-12-24T08:00:00.000Z" }],
  ...extra,
});

beforeAll(async () => {
  harness = await startHarness();
  alice = await harness.signUp("alice@example.com");
  await connectGitHub(harness, alice);
  cloneLocally(harness);
  await readyEnvironment(alice, "demo", { repositories: [{ url: "https://github.com/octo/demo.git" }] });
  gateway = await openRpc(harness, (await pair(harness, alice)).token);
  projectId = (await shellOf(gateway)).snapshot.projects.find((project) => project.repositoryIdentity?.canonicalKey === "github.com/octo/demo")!.id;
  const launched = await gateway.call("orchestration.launchThread", launchPayload(projectId, ON_LAPTOP), 1, 90_000);
  expect(launched.exit).toMatchObject({ _tag: "Success" });
  const { endpoint, token } = await harness.t3cloud.fleet.endpointFor(ON_LAPTOP);
  laptop = await RawRpc.open(socketUrl(endpoint, "/ws?orchestrationProtocol=2"), { authorization: `Bearer ${token}` });
  laptopCheckout = await checkoutOf(ON_LAPTOP);
  linked = await link(harness, alice);
}, 120_000);

afterAll(async () => {
  laptop?.close();
  gateway?.close();
  await harness?.close();
}, 60_000);

test("a real T3 Code links to t3cloud, moves a thread with its uncommitted work, and unlinks", async () => {
  const { pairingUrl } = await alice.client.call(Ops.connectionsCreate, {});
  const made = await laptop.call("peerLinks.link", { url: harness.url, pairingCode: pairingUrl, access: "full-access" }, 1, 60_000);
  expect(made.exit).toMatchObject({ _tag: "Success", value: { label: "t3cloud", access: "full-access", lastError: null } });
  const { environmentId } = made.exit!.value as { environmentId: string };
  const linkedMachines = async () => (await alice.client.call(Ops.connectionsList, {})).filter(({ kind }) => kind === "machine");
  const before = (await linkedMachines()).length;

  await inSandbox(ON_LAPTOP, `set -e; cd ${laptopCheckout}; git checkout -q -b feature; echo one > committed.txt; git add .; git commit -qm local
echo staged > staged.txt; git add staged.txt; echo loose > loose.txt`);
  const options = await laptop.call("threadHandoff.options", { threadId: ON_LAPTOP }, 1, 60_000);
  expect(options.exit).toMatchObject({ _tag: "Success", value: { options: [{ environmentId, projectId, reason: null }] } });
  const started = await laptop.call("threadHandoff.start", { threadId: ON_LAPTOP, environmentId, projectId }, 1, 120_000);
  expect(started.exit).toMatchObject({ _tag: "Success", value: { state: "departed" } });
  const moved = (started.exit!.value as { threadId: string }).threadId;
  expect(moved).toMatch(/^thread:import:[0-9a-f]{32}$/);
  const checkout = await checkoutOf(moved);
  expect(await inSandbox(moved, `cd ${checkout} && git status --short --branch && git log -1 --format=%s && cat committed.txt staged.txt loose.txt`))
    .toBe("## feature\nA  staged.txt\n?? loose.txt\nlocal\none\nstaged\nloose");
  expect((await shellOf(gateway)).snapshot.threads).toContainEqual(expect.objectContaining({ id: moved, projectId }));
  const { token } = await pair(harness, alice);
  for (const id of [moved, encodeURIComponent(moved)]) {
    const read = await fetch(`${harness.url}/api/orchestration/threads/${id}`, { headers: { authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2" } });
    expect(read.status).toBe(200);
  }

  expect((await laptop.call("peerLinks.unlink", { environmentId }, 1, 30_000)).exit).toMatchObject({ _tag: "Success", value: { removed: true, endedThere: true } });
  expect((await linkedMachines()).length).toBe(before - 1);
}, 180_000);

test("an agent elsewhere delegates to a cloud thread, once per request", async () => {
  const request = { projectId, title: "delegated", message: "say hi", clientRequestId: "one", modelSelection: { instanceId: "codex", model: "gpt-5" } };
  const [first, again] = await Promise.all([linked.call("t3_thread_launch", request), linked.call("t3_thread_launch", request)]);
  expect(first).toMatchObject({ ok: true, value: { projectId } });
  expect(first.value.runId).toBeString();
  expect(again.value).toMatchObject({ threadId: first.value.threadId, runId: first.value.runId });
  const { threadId, link: address } = first.value;
  const { environmentId } = (await (await fetch(`${harness.url}/.well-known/t3/environment`)).json()) as { environmentId: string };
  expect(address).toContain(`t3-thread://v2/${environmentId}/${threadId}`);
  expect((await linked.call("t3_thread_list", { clientRequestId: "one" })).value.threads).toMatchObject([{ threadId, title: "delegated", projectId }]);
  expect((await linked.call("t3_thread_read", { threadId, environmentId })).value).toMatchObject({ thread: { threadId } });
  expect((await linked.call("t3_thread_update", { threadId, action: "rename", title: "renamed" }))).toMatchObject({ ok: true });
  expect(await linked.refusal("t3_thread_send", { threadId, message: "x", modelSelection: { instanceId: "off", model: "x" } })).toBe("provider_unavailable");
}, 120_000);

test("a delegated thread starts from the branch it names", async () => {
  const launch = (workspaceStrategy: object, title: string) =>
    linked.call("t3_thread_launch", { projectId, title, modelSelection: { instanceId: "codex", model: "gpt-5" }, workspaceStrategy });
  const [started, branched, onMain, missing] = await Promise.all([
    launch({ type: "worktree", baseRef: "main", branch: "feature/from-main" }, "from main"),
    launch({ type: "worktree", branch: "feature/no-base" }, "without a base"),
    launch({ type: "root", branch: "main" }, "on main"),
    launch({ type: "worktree", baseRef: "nowhere" }, "from nowhere"),
  ]);
  expect(started).toMatchObject({ ok: true, value: { runId: null, status: null } });
  const branchOf = async (threadId: string) => inSandbox(threadId, `cd ${await checkoutOf(threadId)} && git branch --show-current`);
  expect(await branchOf(started.value.threadId)).toBe("feature/from-main");
  expect(await branchOf(branched.value.threadId)).toBe("feature/no-base");
  expect(await branchOf(onMain.value.threadId)).toBe("main");
  expect(missing).toMatchObject({ ok: false, value: { message: "There is no nowhere in this environment's repository." } });
  expect((await linked.call("t3_thread_list", { titleContains: "from nowhere" })).value.total).toBe(0);
}, 120_000);

test("a move with a Git bundle lands once, and a bad one leaves nothing behind", async () => {
  const handoffId = "handoff-one";
  const { tip, snapshot, bytes } = await bundleOf(handoffId);
  const threads = async () => (await linked.call("t3_thread_list", { titleContains: "moved by hand", limit: 100 })).value.total;
  const bundle = async () => ({ attachmentId: (await upload(linked, bytes)).attachmentId, branch: "carried", tip, snapshot });
  const before = await threads();

  const lying = await linked.call("t3_thread_import", importArgs(handoffId, { bundle: { ...(await bundle()), snapshot: tip } }));
  expect(lying).toMatchObject({ ok: false, value: { code: "thread_not_found", message: "The bundle does not hold the work it was sent with." } });
  expect((await linked.call("t3_thread_import", importArgs(handoffId, { bundle: { ...(await bundle()), attachmentId: "confirm-only" } }))).value)
    .toEqual({ code: "thread_not_found", message: "The file must be a pending upload from t3_attachment_prepare_upload." });
  expect(await threads()).toBe(before);

  const args = importArgs(handoffId, { bundle: await bundle() });
  const landed = await linked.call("t3_thread_import", args);
  expect(landed).toMatchObject({ ok: true, value: { created: true, projectId } });
  const { threadId } = landed.value;
  const checkout = await checkoutOf(threadId);
  expect(await inSandbox(threadId, `cd ${checkout} && git branch --show-current && git rev-parse HEAD && cat committed.txt loose.txt && git for-each-ref refs/t3code/handoff`))
    .toBe(`carried\n${tip}\ncommitted\nloose`);
  expect((await linked.call("t3_thread_import", args)).value).toMatchObject({ threadId, created: false });
  expect(await threads()).toBe(before + 1);
}, 180_000);

test("an upload is taken once, at the size it was announced", async () => {
  const bytes = new Uint8Array(1000);
  expect((await upload(linked, bytes, 999)).status).toBe(400);
  expect((await upload(linked, bytes, 1001)).status).toBe(400);
  const { status, url } = await upload(linked, bytes);
  expect(status).toBe(204);
  expect((await fetch(url, { method: "POST", body: bytes })).status).toBe(404);
  const ask = (input: object) => linked.refusal("t3_attachment_prepare_upload", { upload: { type: "file", name: "x", mimeType: "application/x-git-bundle", sizeBytes: 10, ...input } });
  expect(await ask({ sizeBytes: 51 * 1024 * 1024 })).toBe("invalid_request");
  expect(await ask({ mimeType: "image/png" })).toBe("invalid_request");
});

test("uploads under way are never dropped to make room for another", async () => {
  const other = await link(harness, alice);
  const prepare = () => other.call("t3_attachment_prepare_upload", { upload: { type: "file", mimeType: "application/x-git-bundle", sizeBytes: 4 } });
  const prepared = await Promise.all(Array.from({ length: 8 }, prepare));
  expect(prepared.every(({ ok }) => ok)).toBe(true);
  expect(await prepare()).toMatchObject({ ok: false, value: { code: "orchestration_error" } });
  const statuses = await Promise.all(prepared.map(async ({ value }) => (await fetch(`${harness.url}${value.relativeUrl}`, { method: "POST", body: "work" })).status));
  expect(new Set(statuses)).toEqual(new Set([204]));
  await other.call("t3_attachment_discard", { attachmentId: prepared[0]!.value.attachmentId });
  expect((await prepare()).ok).toBe(true);
});
