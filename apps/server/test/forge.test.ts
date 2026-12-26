import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { cloneLocally, connectGitHub } from "./fixtures/github.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc, type RpcReply } from "./rpc.ts";
import { decodes, openRpc, pair } from "./t3.ts";

type Sent = { method: string; path: string; body: Record<string, any>; token: string | null };

let harness: Harness;
let alice: Member;
let token: string;
let rpc: RawRpc;
let bobRpc: RawRpc;
let bobToken: string;
let projectId: string;
let sent: Sent[] = [];
let answer: (request: Sent) => Response | null = () => null;

const at = "2026-01-02T03:04:05Z";
const octo = { __typename: "User", login: "octo", name: null, avatarUrl: "https://avatars.githubusercontent.com/u/23" };
const none = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null }, totalCount: 0 };
const pull = {
  id: "PR_7", number: 7, title: "Add a door", url: "https://github.com/octo/demo/pull/7", isDraft: false, state: "OPEN", headRefName: "door", baseRefName: "main",
  headRefOid: "a".repeat(40), createdAt: at, updatedAt: at, closedAt: null, mergedAt: null, mergeable: "MERGEABLE", author: octo, additions: 3, deletions: 1,
  changedFiles: 1, labels: none, reviewDecision: "APPROVED", reviewRequests: none, autoMergeRequest: null, mergeQueueEntry: null, body: "A door.",
  mergeStateStatus: "CLEAN", maintainerCanModify: true, viewerCanUpdate: true, viewerDidAuthor: false, isCrossRepository: false,
  headRepository: { nameWithOwner: "octo/demo" }, mergedBy: null, mergeCommit: null, latestReviews: none,
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: none } } }] },
};
const repository = {
  nameWithOwner: "octo/demo", viewerPermission: "WRITE", visibility: "PRIVATE", mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
};
const ref = () => ({ projectId, repository: "octo/demo", number: 7 });
const issue = () => ({ projectId, tracker: "github", scope: "octo/demo", key: "4" });
const writes = () => sent.filter(({ method, path, body }) => method !== "GET" && (path !== "/graphql" || String(body.query).startsWith("mutation")));
const errorOf = (reply: RpcReply) => reply.exit?.cause?.find((part) => part._tag === "Fail")?.error as Record<string, unknown> | undefined;

async function ok(method: string, payload: unknown, from = rpc) {
  const reply = await from.call(method, payload);
  expect({ method, exit: reply.exit }).toMatchObject({ method, exit: { _tag: "Success" } });
  decodes(method, reply.exit!.value ?? null);
  return reply.exit!.value as Record<string, any>;
}

function graph({ body }: Sent) {
  const query = String(body.query);
  if (query.startsWith("query{viewer")) return { viewer: { login: "octo", databaseId: 23 } };
  if (query.includes("search(type:ISSUE")) return { r0: { ...none, nodes: [pull] } };
  if (query.includes("node(id:$id)")) return { node: { pullRequest: { number: body.variables.id === "THREAD_7" ? 7 : 8, repository: { nameWithOwner: "octo/demo" } } } };
  if (query.startsWith("query")) return { repository: { ...repository, pullRequest: body.variables.number === 7 ? pull : null } };
  return {};
}

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open" });
  alice = await harness.signUp("alice@example.com");
  const bob = await harness.signUp("bob@example.com");
  const mock = await connectGitHub(harness, alice);
  mock.extra = (url, input) => {
    const { pathname, search } = new URL(url);
    const request: Sent = {
      method: input.method ?? "GET", path: pathname + search, body: input.body ? JSON.parse(String(input.body)) : {}, token: new Headers(input.headers).get("authorization"),
    };
    sent.push(request);
    const own = answer(request);
    if (own) return own;
    if (pathname === "/graphql") return Response.json({ data: graph(request) });
    if (request.method !== "GET") return Response.json({ number: 5, html_url: "https://github.com/octo/demo/issues/5" });
    if (pathname === "/repos/octo/demo/issues/4") return Response.json({ number: 4 });
    if (pathname === "/repos/octo/demo/pulls/7/files") return Response.json([
      { filename: "door.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+open" },
      { filename: "door.png", status: "added", additions: 0, deletions: 0 },
    ]);
    return null;
  };
  cloneLocally(harness);
  token = (await pair(harness, alice)).token;
  bobToken = (await pair(harness, bob)).token;
  rpc = await openRpc(harness, token);
  bobRpc = await openRpc(harness, bobToken);
  projectId = crypto.randomUUID();
  await rpc.call("projectClone.start", { projectId, title: "demo", createdAt: new Date().toISOString(), destinationPath: "~/demo", remoteUrl: "https://github.com/octo/demo.git" });
  await until(async () => (await alice.client.call(Ops.environmentsList, {})).find(({ name }) => name === "demo"), (environment) => environment !== undefined);
}, 60_000);

beforeEach(async () => {
  answer = () => null;
  await rpc.call("pullRequests.invalidate", {});
  sent = [];
});

afterAll(async () => {
  rpc?.close();
  bobRpc?.close();
  await harness?.close();
}, 60_000);

test("pull requests are read with the person's own GitHub account", async () => {
  const list = await ok("pullRequests.list", { state: "open" });
  expect(list).toMatchObject({ viewers: { "github.com": "octo" }, entries: [{ number: 7, projectId, repository: "octo/demo", reviewDecision: "approved", checksState: "passing" }] });
  expect(await ok("pullRequests.summary", ref())).toMatchObject({ number: 7, headSha: pull.headRefOid });
  const detail = await ok("pullRequests.detail", ref());
  expect(detail).toMatchObject({ body: "A door.", visibility: "private", mergeCapabilities: { merge: true, squash: true, rebase: false } });
  expect(detail.viewerPermissions.actions).toContain("merge");
  for (const request of sent) expect(["Bearer ghu_personal", "Bearer ghu_renewed"]).toContain(request.token!);
  expect(writes()).toEqual([]);
});

test("a pull request opens when GitHub hides the team asked to review it", async () => {
  const hidden = { ...pull, reviewRequests: { nodes: [{ requestedReviewer: null }] } };
  const refusal = (...path: Array<string | number>) => ({ type: "FORBIDDEN", message: "Resource not accessible by integration", path: ["repository", "pullRequest", ...path] });
  let errors = [refusal("reviewRequests", "nodes", 0, "requestedReviewer")];
  answer = ({ body }) => (String(body.query).includes("requestedReviewer")
    ? Response.json({ data: { repository: { ...repository, assignableUsers: { ...none, nodes: [{ ...octo, login: "hubot" }] }, pullRequest: hidden } }, errors }) : null);
  expect(await ok("pullRequests.detail", ref())).toMatchObject({ number: 7, body: "A door.", reviewers: [] });
  expect(await ok("pullRequests.summary", ref())).toMatchObject({ number: 7 });
  expect(await ok("pullRequests.reviewerCandidates", ref())).toMatchObject({ candidates: [{ login: "hubot", isRequested: false }] });

  await rpc.call("pullRequests.invalidate", {});
  errors = [...errors, refusal("commits")];
  expect(errorOf(await rpc.call("pullRequests.detail", ref()))).toMatchObject({ _tag: "PullRequestOperationError", operation: "detail" });
});

test("someone who only reads the repository is offered no merge", async () => {
  answer = ({ body }) => (String(body.query).includes("viewerPermission")
    ? Response.json({ data: { repository: { ...repository, viewerPermission: "READ", pullRequest: { ...pull, viewerCanUpdate: false } } } }) : null);
  const { viewerPermissions } = await ok("pullRequests.detail", ref());
  expect(viewerPermissions).toMatchObject({ actions: [], comment: true, labels: false, editChangeRequest: false });
});

test("every check of a pull request is listed, past GitHub's first page", async () => {
  const check = (name: string, conclusion: string) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion, isRequired: true });
  const page = (nodes: object[], endCursor: string | null) => ({ data: { repository: { ...repository, pullRequest: {
    ...pull, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } } } } }] },
  } } } });
  answer = ({ path, body }) => (path === "/graphql" && String(body.query).includes("contexts(")
    ? Response.json(body.variables.after === "more" ? page([check("late", "FAILURE")], null) : page([check("early", "SUCCESS")], "more")) : null);
  for (const method of ["pullRequests.checks", "pullRequests.detail"])
    expect((await ok(method, ref())).checks).toMatchObject([{ name: "early", status: "success" }, { name: "late", status: "failure" }]);
});

test("a merge names the commit the person saw, and other windows hear of it", async () => {
  const refreshes = rpc.call("pullRequests.subscribeRefreshes", { scoped: true });
  await rpc.call("server.probe", {});
  await ok("pullRequests.runAction", { ...ref(), action: "merge", mergeMethod: "squash", expectedHeadSha: pull.headRefOid });
  expect(writes()).toMatchObject([{ method: "PUT", path: "/repos/octo/demo/pulls/7/merge", body: { sha: pull.headRefOid, merge_method: "squash" } }]);
  const [event] = (await refreshes).chunks;
  decodes("pullRequests.subscribeRefreshes", event);
  expect(event).toMatchObject({ reason: "mutation", scope: { projectId, reference: { number: 7 } } });

  sent = [];
  const stale = await rpc.call("pullRequests.runAction", { ...ref(), action: "merge", expectedHeadSha: "b".repeat(40) });
  expect(errorOf(stale)).toMatchObject({ _tag: "PullRequestOperationError", operation: "runAction" });
  expect(writes()).toEqual([]);
});

test("a write aimed at another pull request's thread is refused", async () => {
  await ok("pullRequests.replyToThread", { ...ref(), threadId: "THREAD_7", body: "Done" });
  expect(writes()).toHaveLength(1);
  sent = [];
  for (const [method, input] of [["replyToThread", { threadId: "THREAD_8", body: "Done" }], ["setThreadResolution", { threadId: "THREAD_8", resolved: true }],
    ["updateComment", { commentId: "COMMENT_8", kind: "review-comment", body: "Done" }]] as const)
    expect(errorOf(await rpc.call(`pullRequests.${method}`, { ...ref(), ...input }))).toMatchObject({ _tag: "PullRequestOperationError", reason: "not-found" });
  expect(writes()).toEqual([]);
});

test("GitHub's failures reach T3 as the errors it knows", async () => {
  expect(errorOf(await rpc.call("pullRequests.summary", { ...ref(), number: 9 }))).toMatchObject({ _tag: "PullRequestOperationError", reason: "not-found" });
  expect(errorOf(await rpc.call("pullRequests.summary", { ...ref(), repository: "octo/other" }))).toMatchObject({
    _tag: "PullRequestUnavailableError", reason: "repository-without-project", repository: "octo/other",
  });
  expect(errorOf(await rpc.call("issues.detail", { ...issue(), tracker: "linear" }))).toMatchObject({ _tag: "IssueUnavailableError", reason: "tracker-unsupported" });
  answer = ({ path }) => (path === "/graphql" ? null : new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }));
  expect(errorOf(await rpc.call("issues.comment", { ...issue(), body: "Hi" }))).toMatchObject({ _tag: "IssueOperationError", reason: "rate-limited" });
  for (const errors of [["Review Can not approve your own pull request"], [{ resource: "Review" }, { message: "Review Can not approve your own pull request" }]]) {
    answer = ({ path }) => (path.endsWith("/comments") ? Response.json({ message: "Unprocessable Entity", errors }, { status: 422 }) : null);
    expect(errorOf(await rpc.call("issues.comment", { ...issue(), body: "Hi" }))).toMatchObject({ detail: "GitHub: Review Can not approve your own pull request" });
  }
  answer = () => new Response("{}", { status: 401 });
  expect(errorOf(await rpc.call("pullRequests.summary", ref()))).toMatchObject({ _tag: "PullRequestUnavailableError", reason: "cli-unauthenticated" });
});

test("issues are created, commented and closed", async () => {
  expect(await ok("issues.create", { projectId, tracker: "github", scope: "octo/demo", title: "Broken", body: "It is.", labels: ["bug"], assignees: [] })).toMatchObject({ key: "5", displayKey: "#5" });
  await ok("issues.comment", { ...issue(), body: "Fixed" });
  await ok("issues.setState", { ...issue(), state: "Not planned" });
  expect(writes().at(-1)!.body).toEqual({ state: "closed", state_reason: "not_planned" });
  expect(writes().map(({ method, path }) => `${method} ${path}`)).toEqual([
    "POST /repos/octo/demo/issues", "POST /repos/octo/demo/issues/4/comments", "PATCH /repos/octo/demo/issues/4",
  ]);
  answer = ({ path }) => (path.endsWith("/issues/4") ? Response.json({ number: 4, pull_request: {} }) : null);
  expect(errorOf(await rpc.call("issues.comment", { ...issue(), body: "Hi" }))).toMatchObject({ reason: "not-found" });
});

test("the diff comes over HTTP, with a session", async () => {
  const diff = (bearer: string | null, body: unknown) => fetch(`${harness.url}/api/pull-requests/diff`, {
    method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body),
  });
  const own = await diff(token, ref());
  expect(own.status).toBe(200);
  const found = (await own.json()) as { patch: string; truncated: boolean; nextCursor: string | null };
  expect(found.patch).toContain("+++ b/door.ts\n@@ -0,0 +1 @@\n+open");
  expect(found).toMatchObject({ nextCursor: null });
  expect((await diff(null, ref())).status).toBe(401);
  expect((await diff(token, { number: "x" })).status).toBe(400);
  const other = await diff(bobToken, ref());
  expect(other.status).toBe(503);
  expect(await other.json()).toMatchObject({ _tag: "PullRequestUnavailableError", reason: "repository-without-project" });
});

test("without a GitHub account the screens open and say what to connect", async () => {
  const bobs = crypto.randomUUID();
  await bobRpc.call("projectClone.start", { projectId: bobs, title: "demo", createdAt: new Date().toISOString(), destinationPath: "~/demo", remoteUrl: "https://github.com/octo/demo.git" });
  sent = [];
  const list = await ok("pullRequests.list", { state: "open" }, bobRpc);
  expect(list).toMatchObject({ entries: [], providers: [{ host: "github.com", configured: false }] });
  expect(list.providers[0].detail).toContain("/credentials");
  expect(await ok("issues.list", { state: "open" }, bobRpc)).toMatchObject({ entries: [], trackers: [{ configured: false }] });
  expect(errorOf(await bobRpc.call("pullRequests.summary", { ...ref(), projectId: bobs }))).toMatchObject({ reason: "cli-unauthenticated" });
  expect(failureTag(await bobRpc.call("pullRequests.runAction", { ...ref(), action: "merge" }))).toBe("PullRequestUnavailableError");
  expect(sent).toEqual([]);
});
