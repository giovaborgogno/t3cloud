import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { cloneLocally } from "./fixtures/github.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import type { RawRpc } from "./rpc.ts";
import { decodes, openRpc, pair, readyEnvironment } from "./t3.ts";

const repository = process.env.T3CLOUD_LIVE_GITHUB_REPOSITORY ?? "";
const token = process.env.T3CLOUD_LIVE_GITHUB_TOKEN ?? "";

let harness: Harness;
let owner: Member;
let rpc: RawRpc;
let projectId: string;

const github = async (path: string, body?: object, method = body ? "POST" : "GET") => {
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" }, body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : ((await response.json()) as Record<string, any>);
};

const ask = async (method: string, input: object) => {
  const { exit } = await rpc.call(method, input, 1, 30_000);
  if (exit?._tag !== "Success") throw new Error(`${method}: ${JSON.stringify(exit)}`);
  if (exit.value) decodes(method, exit.value);
  return exit.value as Record<string, any>;
};

async function openPullRequest(name: string) {
  const base = (await github("/git/ref/heads/main"))!.object.sha as string;
  const branch = `${name}-${crypto.randomUUID().slice(0, 8)}`;
  await github("/git/refs", { ref: `refs/heads/${branch}`, sha: base });
  await github(`/contents/${branch}.txt`, { message: `Add ${branch}`, content: btoa("one\ntwo\nthree\n"), branch }, "PUT");
  const { number } = (await github("/pulls", { title: name, body: "opened by a live test", head: branch, base: "main" }))!;
  return { ref: { projectId, repository, number: number as number }, file: `${branch}.txt`, branch };
}

describe.skipIf(!repository || !token)("changes on real GitHub, live", () => {
  beforeAll(async () => {
    harness = await startHarness();
    owner = await harness.signUp("owner@example.com");
    cloneLocally(harness);
    await owner.client.call(Ops.credentialsSet, { name: "GITHUB_TOKEN", value: token });
    await readyEnvironment(owner, "live", { repositories: [{ url: `https://github.com/${repository}.git` }] });
    rpc = await openRpc(harness, (await pair(harness, owner)).token);
    const shell = (await rpc.call("orchestration.subscribeShell", {})).chunks[0] as { snapshot: { projects: { id: string; title: string }[] } };
    projectId = shell.snapshot.projects.find(({ title }) => title === "live")!.id;
  }, 60_000);

  afterAll(async () => {
    rpc?.close();
    await harness?.close();
  }, 30_000);

  test("a pull request is discussed, reviewed, merged and its branch deleted", async () => {
    const { ref, file, branch } = await openPullRequest("review-me");
    await ask("pullRequests.update", { ...ref, title: "review-me, renamed", body: "new body" });
    await ask("pullRequests.comment", { ...ref, body: "first comment" });
    await ask("pullRequests.setLabels", { ...ref, labels: ["bug", "enhancement"], applied: true });
    await ask("pullRequests.setLabels", { ...ref, labels: ["bug"], applied: false });
    await ask("pullRequests.setReaction", { ...ref, content: "rocket", reacted: true });
    await ask("pullRequests.setFilesViewed", { ...ref, files: [{ path: file, viewed: true }] });
    await ask("pullRequests.submitReview", { ...ref, verdict: "comment", body: "a review", comments: [
      { path: file, position: { kind: "added", newLine: 2 }, body: "on one line" },
      { path: file, startPosition: { kind: "added", newLine: 1 }, position: { kind: "added", newLine: 3 }, body: "on a range" },
    ] });
    const detail = await ask("pullRequests.detail", ref);
    expect(detail).toMatchObject({ title: "review-me, renamed", body: "new body" });
    expect(detail.labels.map(({ name }: { name: string }) => name)).toEqual(["enhancement"]);

    const activity = await ask("pullRequests.activity", ref);
    expect(activity.reactions).toMatchObject([{ content: "rocket" }]);
    expect(activity.reviewThreads.length).toBe(2);
    const comment = activity.comments.find(({ body }: { body: string }) => body === "first comment");
    const [thread] = activity.reviewThreads;
    await ask("pullRequests.updateComment", { ...ref, commentId: comment.id, kind: "issue-comment", body: "edited comment" });
    await ask("pullRequests.updateComment", { ...ref, commentId: thread.comments[0].id, kind: "review-comment", body: "edited in review" });
    await ask("pullRequests.setReaction", { ...ref, subjectId: comment.id, content: "eyes", reacted: true });
    await ask("pullRequests.replyToThread", { ...ref, threadId: thread.id, body: "a reply" });
    await ask("pullRequests.setThreadResolution", { ...ref, threadId: thread.id, resolved: true });
    const later = await ask("pullRequests.activity", ref);
    expect(later.comments.map(({ body }: { body: string }) => body)).toContain("edited comment");
    const settled = later.reviewThreads.find(({ id }: { id: string }) => id === thread.id);
    expect(settled.isResolved).toBe(true);
    expect(settled.comments.map(({ body }: { body: string }) => body)).toEqual(["edited in review", "a reply"]);
    await ask("pullRequests.setThreadResolution", { ...ref, threadId: thread.id, resolved: false });

    for (const [action, state] of [["close", "closed"], ["reopen", "open"]] as const) {
      await ask("pullRequests.runAction", { ...ref, action });
      expect((await github(`/pulls/${ref.number}`))!.state).toBe(state);
    }
    await until(() => github(`/pulls/${ref.number}`), (pull) => pull!.mergeable === true);
    await ask("pullRequests.runAction", { ...ref, action: "merge", mergeMethod: "squash", expectedHeadSha: detail.headSha });
    expect((await github(`/pulls/${ref.number}`))!.merged).toBe(true);
    await ask("pullRequests.runAction", { ...ref, action: "delete-branch" });
    expect(await github(`/git/ref/heads/${branch}`).then(() => "still there", () => "gone")).toBe("gone");
  }, 90_000);

  test("a branch that fell behind is updated", async () => {
    const [behind, ahead] = [await openPullRequest("behind"), await openPullRequest("ahead")];
    await until(() => github(`/pulls/${ahead.ref.number}`), (pull) => pull!.mergeable === true);
    await ask("pullRequests.runAction", { ...ahead.ref, action: "merge", mergeMethod: "merge" });
    const before = (await github(`/pulls/${behind.ref.number}`))!.head.sha;
    await ask("pullRequests.runAction", { ...behind.ref, action: "update-branch", updateMethod: "merge" });
    await until(() => github(`/pulls/${behind.ref.number}`), (pull) => pull!.head.sha !== before);
    for (const { ref } of [behind, ahead]) {
      if (ref === behind.ref) await ask("pullRequests.runAction", { ...ref, action: "close" });
      await ask("pullRequests.runAction", { ...ref, action: "delete-branch" });
    }
  }, 90_000);

  test("an issue is created, edited, discussed and closed", async () => {
    const scope = { projectId, tracker: "github", scope: repository };
    const login = (await (await fetch("https://api.github.com/user", { headers: { authorization: `Bearer ${token}` } })).json() as { login: string }).login;
    const { key } = await ask("issues.create", { ...scope, title: "from a live test", body: "", labels: ["bug"], assignees: [login] });
    const issue = { ...scope, key };
    await ask("issues.update", { ...issue, title: "renamed", labels: ["question"], assignees: [] });
    await ask("issues.comment", { ...issue, body: "a comment" });
    await ask("issues.react", { ...issue, content: "heart", reacted: true });
    const { comments } = await ask("issues.detail", { ...issue, refresh: true });
    await ask("issues.react", { ...issue, subjectId: comments[0].id, content: "laugh", reacted: true });
    const detail = await ask("issues.detail", { ...issue, refresh: true });
    expect(detail).toMatchObject({ title: "renamed", labels: [{ name: "question" }], reactions: [{ content: "heart" }] });
    const closed = detail.states.find(({ closeReason }: { closeReason?: string }) => closeReason === "not-planned");
    await ask("issues.setState", { ...issue, state: closed.name });
    expect(await github(`/issues/${key}`)).toMatchObject({ state: "closed", state_reason: "not_planned" });
  }, 60_000);
});
