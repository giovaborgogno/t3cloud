import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import type * as T3 from "@t3tools/contracts/pullRequest";
import type { Owner } from "../core/services.ts";
import {
  ForgeError, GITHUB_HOST, inChunks, oncePerRepository, ownerAndName, quoted, repositoryPath, searchWords,
  type Account, type ForgeProject, type GitHubClient, type Page,
} from "./github-client.ts";
import {
  ACTOR, COMMENT, LABEL, REACTIONS, checksQuery, nodesOf, reactionContent, toActor, toChecks, toChecksState, toComment, toLabels,
  toMergeability, toReactions, toReviewDecision, toState, type Nodes, type RawActor, type RawCheck, type RawComment, type RawLabel,
} from "./github-json.ts";
import { filesPatch, type RestFile } from "./patch.ts";

type Ref = Pick<T3.PullRequestRef, "projectId" | "repository" | "number" | "host" | "expectedAccountId">;
type Reviewer = { __typename: string; login?: string; name?: string | null; avatarUrl?: string | null; slug?: string } | null;
type MergeMethod = "MERGE" | "SQUASH" | "REBASE";

interface RawRow {
  number: number; title: string; url: string; isDraft: boolean; state: string; headRefName: string; baseRefName: string; headRefOid: string;
  createdAt: string; updatedAt: string; closedAt: string | null; mergedAt: string | null; mergeable: string; author: RawActor;
  additions: number; deletions: number; changedFiles: number; labels: Nodes<RawLabel>; reviewDecision: string | null;
  reviewRequests: Nodes<{ requestedReviewer: Reviewer }>;
  autoMergeRequest: { mergeMethod: MergeMethod } | null;
  mergeQueueEntry?: { state: string; position: number } | null;
  commits: Nodes<{ commit: { statusCheckRollup: { state: string } | null } }>;
}

interface RawDetail extends Omit<RawRow, "commits"> {
  id: string; body: string; mergeStateStatus: string; maintainerCanModify: boolean; viewerCanUpdate: boolean; viewerDidAuthor: boolean;
  isCrossRepository: boolean; headRepository: { nameWithOwner: string } | null; mergedBy: RawActor; mergeCommit: { oid: string } | null;
  latestReviews: Nodes<{ author: RawActor }>;
  commits: Nodes<{ commit: { statusCheckRollup: { state: string; contexts: Page & Nodes<RawCheck> } | null } }>;
}

interface RawRepository {
  viewerPermission: string | null; visibility: string;
  mergeCommitAllowed: boolean; squashMergeAllowed: boolean; rebaseMergeAllowed: boolean;
}

interface RawThread {
  id: string; path: string; line: number | null; originalLine: number | null; diffSide: string; isResolved: boolean; isOutdated: boolean;
  viewerCanResolve: boolean; viewerCanUnresolve: boolean;
  comments: Page & { totalCount: number; nodes: Array<(RawComment & { pullRequestReview: { url: string } | null }) | null> };
}

type ViewedFiles = Page & { nodes: Array<{ path: string; viewerViewedState: string } | null> };

const REVIEWER = `requestedReviewer{__typename ...on User{login name avatarUrl}...on Bot{login avatarUrl}...on Mannequin{login avatarUrl}...on Team{name slug avatarUrl}}`;
const ROW = `number title url isDraft state headRefName baseRefName headRefOid createdAt updatedAt closedAt mergedAt mergeable
  additions deletions changedFiles reviewDecision author{${ACTOR}} labels(first:20){nodes{${LABEL}}} reviewRequests(first:30){nodes{${REVIEWER}}}
  autoMergeRequest{mergeMethod} mergeQueueEntry{state position}`;
const ROLLUP = "commits(last:1){nodes{commit{statusCheckRollup{state}}}}";
const THREAD_COMMENT = `${COMMENT} pullRequestReview{url}`;
const REPOSITORY_FIELDS = "viewerPermission visibility mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed";
const REF = "$owner:String!,$name:String!,$number:Int!";
const PULL = "repository(owner:$owner,name:$name){pullRequest(number:$number)";

const DETAIL = `query(${REF}){repository(owner:$owner,name:$name){${REPOSITORY_FIELDS} pullRequest(number:$number){${ROW}
  id body mergeStateStatus maintainerCanModify viewerCanUpdate viewerDidAuthor isCrossRepository headRepository{nameWithOwner}
  mergedBy{${ACTOR}} mergeCommit{oid} latestReviews(first:50){nodes{author{${ACTOR}}}}
  commits(last:1){nodes{commit{${checksQuery()}}}}}}}`;
const NODE_ID = `query(${REF}){${PULL}{id}}}`;
const SUMMARY = `query(${REF}){${PULL}{${ROW} ${ROLLUP}}}}`;
const CHECK_LIST = `query(${REF}){${PULL}{state commits(last:1){nodes{commit{${checksQuery()}}}}}}}`;
const MORE_CHECKS = `query(${REF},$after:String){${PULL}{commits(last:1){nodes{commit{${checksQuery(",after:$after")}}}}}}}`;
const ACTIVITY = `query(${REF}){${PULL}{author{${ACTOR}} ${REACTIONS}
  comments(last:100){totalCount pageInfo{hasPreviousPage}nodes{${COMMENT}}}
  reviews(last:100){totalCount pageInfo{hasPreviousPage}nodes{${COMMENT} state}}
  latestReviews(first:50){nodes{state author{${ACTOR}}}}
  reviewThreads(first:100){pageInfo{hasNextPage}nodes{id path line originalLine diffSide isResolved isOutdated viewerCanResolve viewerCanUnresolve
    comments(first:50){totalCount pageInfo{hasNextPage endCursor}nodes{${THREAD_COMMENT}}}}}
  commits(last:100){nodes{commit{oid messageHeadline committedDate additions deletions changedFilesIfAvailable authors(first:5){nodes{user{${ACTOR}}}}}}}}}}`;
const SUBJECT = `query($id:ID!){node(id:$id){
  ...on PullRequestReviewThread{pullRequest{number repository{nameWithOwner}}}
  ...on PullRequestReviewComment{pullRequest{number repository{nameWithOwner}}}
  ...on PullRequestReview{pullRequest{number repository{nameWithOwner}}}
  ...on IssueComment{pullRequest{number repository{nameWithOwner}}}
  ...on PullRequest{number repository{nameWithOwner}}}}`;

const VIEWED_FILES = `query(${REF},$after:String){${PULL}{files(first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{path viewerViewedState}}}}}`;

const METHODS: Record<string, MergeMethod> = { merge: "MERGE", squash: "SQUASH", rebase: "REBASE" };
const methodName = (method: MergeMethod) => method.toLowerCase() as "merge" | "squash" | "rebase";
const CAN_WRITE = new Set(["ADMIN", "MAINTAIN", "WRITE"]);
const CAN_TRIAGE = new Set([...CAN_WRITE, "TRIAGE"]);
const VERDICTS = ["comment", "approve", "request-changes"] as const;
const ACTIONS = ["merge", "ready", "draft", "close", "reopen", "delete-branch", "update-branch", "enable-auto-merge", "disable-auto-merge"] as const;
type Action = (typeof ACTIONS)[number];
const DIFF_FILES_PER_PAGE = 100;
const MAX_VIEWED_PAGES = 10;
const MAX_CHECK_PAGES = 10;
const MAX_FILTERED_REPOSITORIES = 10;

const requireCommit = (commit: string) => {
  if (!/^[0-9a-f]{7,64}$/i.test(commit)) throw new ForgeError("not-found", "That is not a commit.");
};
const queueState = (state: string) => ({ QUEUED: "queued", AWAITING_CHECKS: "awaiting-checks", MERGEABLE: "mergeable", UNMERGEABLE: "unmergeable", LOCKED: "locked" })[state] ?? "queued";

const contextsOf = (pull: Pick<RawDetail, "commits">) => nodesOf(pull.commits)[0]?.commit.statusCheckRollup?.contexts;

const requested = (raw: RawRow["reviewRequests"]) => nodesOf(raw).flatMap(({ requestedReviewer }) => (requestedReviewer ? [requestedReviewer] : []));

const reviewerActor = (reviewer: NonNullable<Reviewer>) =>
  reviewer.__typename === "Team" ? { login: reviewer.slug!, name: reviewer.name ?? null, avatarUrl: reviewer.avatarUrl ?? null } : toActor(reviewer as RawActor);

const autoMerge = (row: RawRow | RawDetail) => ({
  autoMergeEnabled: row.autoMergeRequest !== null || Boolean(row.mergeQueueEntry),
  ...(row.autoMergeRequest ? { autoMergeMethod: methodName(row.autoMergeRequest.mergeMethod) } : {}),
  ...(row.mergeQueueEntry ? { mergeQueue: { state: queueState(row.mergeQueueEntry.state), position: Math.max(0, row.mergeQueueEntry.position) } } : {}),
});

const base = (row: RawRow | RawDetail) => ({
  number: row.number, title: row.title, url: row.url, state: toState(row.state), isDraft: row.isDraft,
  headBranch: row.headRefName, baseBranch: row.baseRefName, createdAt: row.createdAt, updatedAt: row.updatedAt,
  author: toActor(row.author), additions: row.additions, deletions: row.deletions, mergeability: toMergeability(row.mergeable),
});

function searchQuery(repository: string, account: Account, input: T3.PullRequestListInput) {
  const { filters = {} } = input;
  const review = { approved: "approved", "changes-requested": "changes_requested", "review-required": "required", none: "none" };
  const author = filters.author && (/^@?me$/i.test(filters.author.trim()) ? account.login : filters.author);
  return [
    "is:pr", `repo:${repository}`,
    ...(input.state === "all" ? [] : input.state === "closed" ? ["is:closed", "is:unmerged"] : [`is:${input.state}`]),
    ...(input.involvement === "reviewing" ? [`review-requested:${account.login}`] : input.involvement === "authored" ? [`author:${account.login}`] : []),
    ...(filters.draft ? [`draft:${filters.draft === "only"}`] : []),
    ...(filters.review ? [`review:${review[filters.review]}`] : []),
    ...(filters.checks ? [`status:${filters.checks === "passing" ? "success" : "failure"}`] : []),
    ...(filters.labels ?? []).filter((group) => group.length).map((group) => `label:${group.map(quoted).join(",")}`),
    ...(filters.excludedLabels ?? []).map((label) => `-label:${quoted(label)}`),
    ...(author ? [`author:${quoted(author)}`] : []),
    "sort:updated-desc", ...searchWords(input.query),
  ].join(" ");
}

export class PullRequests {
  private readonly refreshes = Effect.runSync(PubSub.unbounded<{ owner: Owner; event: Record<string, unknown> }>());
  private readonly streamId = crypto.randomUUID();
  private revision = 0;

  constructor(private readonly github: GitHubClient) {}

  subscribeRefreshes(owner: Owner, scoped: boolean) {
    return Stream.unwrap(Effect.map(PubSub.subscribe(this.refreshes), (subscription) => Stream.fromSubscription(subscription).pipe(
      Stream.filter((change) => change.owner.userId === owner.userId && change.owner.organizationId === owner.organizationId),
      Stream.map(({ event }) => (scoped ? event : event.revision)),
    )));
  }

  private changed(owner: Owner, reason: "mutation" | "invalidate", ref?: Ref) {
    this.github.forget(owner);
    const event = {
      revision: ++this.revision, streamId: this.streamId, reason,
      ...(ref ? { scope: {
        projectId: ref.projectId, repositories: [{ host: GITHUB_HOST, repository: ref.repository }],
        reference: { projectId: ref.projectId, repository: ref.repository, number: ref.number },
      } } : {}),
    };
    Effect.runSync(PubSub.publish(this.refreshes, { owner, event }));
  }

  invalidate(owner: Owner, input: T3.PullRequestInvalidateInput) {
    this.changed(owner, "invalidate", input.reference);
  }

  private async open(owner: Owner, ref: Ref) {
    const project = await this.github.project(owner, ref);
    const account = await this.github.account(owner, ref.expectedAccountId);
    return { project, account, variables: { ...ownerAndName(project.repository), number: ref.number } };
  }

  private async pull<T>(owner: Owner, ref: Ref, kind: string, query: string, extra: Record<string, unknown> = {}) {
    const { project, account, variables } = await this.open(owner, ref);
    const repository = await this.github.read(account, [kind, project.repository.toLowerCase(), ref.number], async () => {
      const { data } = await this.github.graph<{ repository: (RawRepository & { pullRequest: T | null }) | null }>(account.token, query, { ...variables, ...extra });
      if (!data.repository?.pullRequest) throw new ForgeError("not-found", `${project.repository} has no pull request #${ref.number}.`);
      return data.repository as RawRepository & { pullRequest: T };
    });
    return { project, account, repository, pull: repository.pullRequest };
  }

  private async listed(owner: Owner, input: { projectId?: string; projectIds?: readonly string[]; host?: string }) {
    const wanted = input.projectIds ? new Set<string>(input.projectIds) : null;
    return (await this.github.projects(owner)).filter((project) =>
      (!input.projectId || project.id === input.projectId) && (!wanted || wanted.has(project.id)) && (!input.host || project.host === input.host.toLowerCase()));
  }

  async list(owner: Owner, input: T3.PullRequestListInput) {
    const projects = await this.listed(owner, input);
    const hosts = [...Map.groupBy(projects, (project) => project.host)];
    const onGitHub = projects.filter((project) => project.host === GITHUB_HOST);
    const account = onGitHub.length ? await this.github.accountIfConnected(owner) : null;
    const result = {
      viewers: account ? { [GITHUB_HOST]: account.login } : {},
      providers: hosts.map(([host, own]) => ({
        host, kind: own[0]!.provider, searchesOnHost: host === GITHUB_HOST, projectCount: own.length, projectIds: own.map(({ id }) => id),
        configured: host === GITHUB_HOST && account !== null,
        detail: host !== GITHUB_HOST ? `t3cloud does not read ${host} yet.` : account ? null : this.github.requirement,
        ...(host === GITHUB_HOST ? { actions: [...ACTIONS] } : {}),
      })),
    };
    if (!account) return { ...result, entries: [], errors: [], truncated: false, nextCursors: {} };
    const { rows, errors, nextCursors } = await this.github.search<RawRow>(account, oncePerRepository(onGitHub), {
      fields: `...on PullRequest{${ROW} ${ROLLUP}}`, limit: input.limit, cursors: input.cursors,
      queryFor: (repository) => searchQuery(repository, account, input),
    });
    const entries = rows.map(({ project, row }) => this.entry(project, account, row)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { ...result, entries, errors, truncated: Object.keys(nextCursors).length > 0, nextCursors };
  }

  private entry(project: ForgeProject, account: Account, row: RawRow) {
    const checksState = toChecksState(nodesOf(row.commits)[0]?.commit.statusCheckRollup?.state);
    const reviewDecision = toReviewDecision(row.reviewDecision);
    return {
      ...base(row), provider: "github", host: GITHUB_HOST, viewer: account.login,
      projectId: project.id, projectTitle: project.title, repository: project.repository, labels: toLabels(row.labels),
      viewerReviewRequested: requested(row.reviewRequests).some((reviewer) => reviewer.login === account.login),
      ...(checksState ? { checksState } : {}), ...(reviewDecision ? { reviewDecision } : {}),
    };
  }

  async listStats(owner: Owner, input: T3.PullRequestListStatsInput) {
    if (!input.refs.length) return { stats: [] };
    const projects = await this.github.projects(owner);
    const known = new Map(projects.filter(({ host }) => host === GITHUB_HOST).map((project) => [project.repository.toLowerCase(), project]));
    const refs = input.refs.filter((ref) => known.has(ref.repository.toLowerCase()));
    const account = await this.github.account(owner);
    const stats = await inChunks(refs, 50, async (chunk) => {
      const variables = Object.fromEntries(chunk.flatMap((ref, index) => {
        const { owner: login, name } = ownerAndName(known.get(ref.repository.toLowerCase())!.repository);
        return [[`o${index}`, login], [`n${index}`, name], [`p${index}`, ref.number]];
      }));
      const query = `query(${chunk.map((_, index) => `$o${index}:String!,$n${index}:String!,$p${index}:Int!`).join(",")}){${chunk
        .map((_, index) => `r${index}:repository(owner:$o${index},name:$n${index}){pullRequest(number:$p${index}){additions deletions}}`).join(" ")}}`;
      const { data } = await this.github.graph<Record<string, { pullRequest: { additions: number; deletions: number } | null } | null>>(account.token, query, variables, true);
      return chunk.flatMap((ref, index) => {
        const pull = data[`r${index}`]?.pullRequest;
        return pull ? [{ projectId: ref.projectId, host: GITHUB_HOST, repository: ref.repository, number: ref.number, additions: pull.additions, deletions: pull.deletions }] : [];
      });
    });
    return { stats: stats.flat() };
  }

  async summary(owner: Owner, ref: Ref) {
    const { project, pull } = await this.pull<RawRow>(owner, ref, "summary", SUMMARY);
    return {
      ...base(pull), ...autoMerge(pull), provider: "github", projectId: ref.projectId, repository: project.repository,
      closedAt: pull.closedAt, mergedAt: pull.mergedAt, changedFiles: pull.changedFiles, headSha: pull.headRefOid, stack: null,
      reviewDecision: toReviewDecision(pull.reviewDecision),
      checksState: toChecksState(nodesOf(pull.commits)[0]?.commit.statusCheckRollup?.state),
    };
  }

  async preview(owner: Owner, ref: Ref) {
    const { project, pull } = await this.pull<RawRow>(owner, ref, "summary", SUMMARY);
    const { number, title, url, author, state, isDraft, createdAt, updatedAt } = base(pull);
    return { projectId: ref.projectId, repository: project.repository, number, title, url, author, state, isDraft, createdAt, updatedAt };
  }

  private permissions(repository: RawRepository, pull: RawDetail) {
    const write = CAN_WRITE.has(repository.viewerPermission ?? "");
    const change = write || pull.viewerCanUpdate;
    const allowed: Record<Action, boolean> = {
      merge: write, ready: change, draft: change, close: change, reopen: change,
      "delete-branch": write && !pull.isCrossRepository, "update-branch": change, "enable-auto-merge": write, "disable-auto-merge": write,
    };
    return {
      actions: ACTIONS.filter((action) => allowed[action]), comment: true, resolve: write || pull.viewerDidAuthor,
      verdicts: pull.viewerDidAuthor ? ["comment"] : [...VERDICTS], requestReviewers: change,
      updateMethods: change ? ["merge", "rebase"] : [], labels: CAN_TRIAGE.has(repository.viewerPermission ?? ""),
      editChangeRequest: pull.viewerCanUpdate, maintainerEdits: pull.viewerDidAuthor && pull.isCrossRepository,
    };
  }

  async detail(owner: Owner, ref: Ref) {
    const { project, account, repository, pull } = await this.pull<RawDetail>(owner, ref, "detail", DETAIL);
    const reviewers = new Map([
      ...requested(pull.reviewRequests).map(reviewerActor),
      ...nodesOf(pull.latestReviews).map(({ author }) => toActor(author)),
    ].flatMap((actor) => (actor ? [[actor.login, actor] as const] : [])));
    const methods = [
      ...(repository.mergeCommitAllowed ? ["merge"] : []), ...(repository.squashMergeAllowed ? ["squash"] : []), ...(repository.rebaseMergeAllowed ? ["rebase"] : []),
    ];
    const mergedBy = toActor(pull.mergedBy);
    return {
      ...base(pull), ...autoMerge(pull), provider: "github", projectId: ref.projectId, projectTitle: project.title, workspaceRoot: project.workspaceRoot,
      repository: project.repository, body: pull.body, changedFiles: pull.changedFiles, headSha: pull.headRefOid,
      headRepositoryNameWithOwner: pull.headRepository?.nameWithOwner ?? null, viewer: account.login,
      mergedAt: pull.mergedAt, closedAt: pull.closedAt, reviewers: [...reviewers.values()], labels: toLabels(pull.labels),
      ...(pull.mergeCommit ? { mergeCommitSha: pull.mergeCommit.oid } : {}), ...(mergedBy ? { mergedBy } : {}),
      checks: await this.allChecks(owner, ref, pull),
      baseComparison: pull.mergeStateStatus === "BEHIND" ? "behind" : "unknown",
      reviewDecision: toReviewDecision(pull.reviewDecision), maintainerCanModify: pull.maintainerCanModify,
      visibility: repository.visibility === "PUBLIC" ? "public" : "private",
      mergeCapabilities: { merge: repository.mergeCommitAllowed, squash: repository.squashMergeAllowed, rebase: repository.rebaseMergeAllowed },
      viewerPermissions: this.permissions(repository, pull),
      capabilities: {
        diff: true, comment: true, actions: [...ACTIONS], mergeMethods: methods, deleteBranch: true, updateMethods: ["merge", "rebase"], search: true,
        reactions: true, viewedFiles: "host", labels: true, mentions: true, referenceSigils: ["#"],
        review: { inlineComment: true, rangeComment: true, reply: true, resolve: true, verdicts: [...VERDICTS] },
        reviewers: { request: true, listCandidates: true, searchCandidates: true },
        edit: { changeRequest: true, comment: true, maintainerEdits: true },
      },
    };
  }

  async checks(owner: Owner, ref: Ref) {
    const { pull } = await this.pull<Pick<RawDetail, "state" | "commits">>(owner, ref, "checks", CHECK_LIST);
    return { state: toState(pull.state), checks: await this.allChecks(owner, ref, pull) };
  }

  private async allChecks(owner: Owner, ref: Ref, pull: Pick<RawDetail, "commits">) {
    const checks: RawCheck[] = [];
    let contexts = contextsOf(pull);
    for (let page = 1; contexts; page++) {
      checks.push(...nodesOf<RawCheck>(contexts));
      const { hasNextPage, endCursor } = contexts.pageInfo;
      if (!hasNextPage || !endCursor || page === MAX_CHECK_PAGES) break;
      contexts = contextsOf((await this.pull<Pick<RawDetail, "commits">>(owner, ref, `checks after ${endCursor}`, MORE_CHECKS, { after: endCursor })).pull);
    }
    return toChecks(checks);
  }

  private toThread(raw: RawThread, viewer: string) {
    return {
      id: raw.id, path: raw.path, line: raw.line ?? raw.originalLine, side: raw.diffSide === "LEFT" ? "left" : "right",
      isResolved: raw.isResolved, isOutdated: raw.isOutdated, canResolve: raw.isResolved ? raw.viewerCanUnresolve : raw.viewerCanResolve,
      comments: nodesOf(raw.comments).map((comment) => this.toThreadComment(comment, viewer)), commentCount: raw.comments.totalCount,
      ...(raw.comments.pageInfo.hasNextPage && raw.comments.pageInfo.endCursor ? { nextCommentsCursor: raw.comments.pageInfo.endCursor } : {}),
    };
  }

  private toThreadComment(raw: RawComment & { pullRequestReview: { url: string } | null }, viewer: string) {
    return { ...toComment(raw, viewer), reviewUrl: raw.pullRequestReview?.url ?? null };
  }

  async activity(owner: Owner, ref: Ref) {
    type Counted<T> = { totalCount: number; pageInfo: { hasPreviousPage: boolean }; nodes: Array<T | null> };
    type RawCommit = {
      oid: string; messageHeadline: string; committedDate: string; additions: number; deletions: number; changedFilesIfAvailable: number | null;
      authors: Nodes<{ user: RawActor }>;
    };
    const { account, pull } = await this.pull<{
      author: RawActor; reactionGroups: RawComment["reactionGroups"]; comments: Counted<RawComment>; reviews: Counted<RawComment & { state: string }>;
      latestReviews: Nodes<{ state: string; author: RawActor }>; reviewThreads: Page & { nodes: Array<RawThread | null> }; commits: Nodes<{ commit: RawCommit }>;
    }>(owner, ref, "activity", ACTIVITY);
    const viewer = account.login;
    const latest = nodesOf(pull.latestReviews).flatMap(({ state, author }) => {
      const actor = toActor(author);
      return actor ? [{ state, actor }] : [];
    });
    const reviews = nodesOf(pull.reviews).filter((review) => review.state !== "PENDING" && (review.body?.trim() || review.state !== "COMMENTED"));
    const comments = [
      ...nodesOf(pull.comments).map((comment) => ({ ...toComment(comment, viewer), kind: "issue-comment", path: null, reviewState: null })),
      ...reviews.map((review) => ({ ...toComment(review, viewer), kind: "review", path: null, reviewState: review.state, canEdit: false })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      author: toActor(pull.author), reviewers: latest.map(({ actor }) => actor),
      currentApprovers: latest.filter(({ state }) => state === "APPROVED").map(({ actor }) => actor),
      comments, commentCount: pull.comments.totalCount + pull.reviews.totalCount,
      commentsTruncated: pull.comments.pageInfo.hasPreviousPage || pull.reviews.pageInfo.hasPreviousPage,
      reviewThreads: nodesOf(pull.reviewThreads).map((thread) => this.toThread(thread, viewer)),
      reviewThreadsTruncated: pull.reviewThreads.pageInfo.hasNextPage,
      reactions: toReactions(pull.reactionGroups, viewer),
      commits: nodesOf(pull.commits).map(({ commit }) => ({
        oid: commit.oid, messageHeadline: commit.messageHeadline, committedDate: commit.committedDate, additions: commit.additions, deletions: commit.deletions,
        ...(commit.changedFilesIfAvailable === null ? {} : { changedFiles: commit.changedFilesIfAvailable }),
        authors: nodesOf(commit.authors).flatMap(({ user }) => toActor(user) ?? []),
      })),
    };
  }

  private async subject(account: Account, project: ForgeProject, ref: Ref, id: string) {
    type Pull = { number: number; repository: { nameWithOwner: string } };
    const { data } = await this.github.graph<{ node: (Partial<Pull> & { pullRequest?: Pull | null }) | null }>(account.token, SUBJECT, { id });
    const pull = data.node?.pullRequest ?? data.node;
    if (pull?.number !== ref.number || pull.repository?.nameWithOwner.toLowerCase() !== project.repository.toLowerCase())
      throw new ForgeError("not-found", "That is not part of this pull request.");
    return id;
  }

  async threadComments(owner: Owner, input: T3.PullRequestThreadCommentsInput) {
    const { project, account } = await this.open(owner, input);
    await this.subject(account, project, input, input.threadId);
    const { data } = await this.github.graph<{ node: Pick<RawThread, "comments"> }>(account.token,
      `query($id:ID!,$after:String){node(id:$id){...on PullRequestReviewThread{comments(first:50,after:$after){totalCount pageInfo{hasNextPage endCursor}nodes{${THREAD_COMMENT}}}}}}`,
      { id: input.threadId, after: input.cursor });
    const { pageInfo } = data.node.comments;
    return {
      comments: nodesOf(data.node.comments).map((comment) => this.toThreadComment(comment, account.login)),
      nextCursor: pageInfo.hasNextPage ? pageInfo.endCursor : null,
    };
  }

  async diff(owner: Owner, input: T3.PullRequestDiffInput) {
    const { project, account } = await this.open(owner, input);
    if (input.commit) requireCommit(input.commit);
    const page = input.cursor === undefined ? 1 : Number(input.cursor);
    if (!Number.isInteger(page) || page < 1 || page > 100) throw new ForgeError("failed", "That page of the diff does not exist.");
    const path = repositoryPath(project.repository);
    const query = `per_page=${DIFF_FILES_PER_PAGE}&page=${page}`;
    const files = await this.github.read(account, ["diff", project.repository.toLowerCase(), input.number, input.commit ?? null, page], async () =>
      input.commit
        ? (await this.github.rest<{ files?: RestFile[] }>(account.token, `${path}/commits/${input.commit}?${query}`)).files ?? []
        : this.github.rest<RestFile[]>(account.token, `${path}/pulls/${input.number}/files?${query}`));
    const { patch, omitted } = filesPatch(files);
    return { patch, truncated: omitted.length > 0, nextCursor: files.length === DIFF_FILES_PER_PAGE ? String(page + 1) : null, omittedFileStats: omitted };
  }

  async diffFileContents(owner: Owner, input: T3.PullRequestDiffFileContentsInput) {
    const { project, account, variables } = await this.open(owner, input);
    const path = repositoryPath(project.repository);
    const ends = await this.github.read(account, ["ends", project.repository.toLowerCase(), input.number, input.commit ?? null], async () => {
      if (input.commit) {
        requireCommit(input.commit);
        const commit = await this.github.rest<{ sha: string; parents: Array<{ sha: string }> }>(account.token, `${path}/commits/${input.commit}`);
        return { before: commit.parents[0]?.sha ?? null, after: commit.sha };
      }
      const pull = await this.github.rest<{ base: { sha: string }; head: { sha: string } }>(account.token, `${path}/pulls/${input.number}`);
      const compared = await this.github.rest<{ merge_base_commit: { sha: string } }>(account.token, `${path}/compare/${pull.base.sha}...${pull.head.sha}?per_page=1`);
      return { before: compared.merge_base_commit.sha, after: pull.head.sha };
    });
    type Blob = { text?: string | null; isBinary?: boolean; isTruncated?: boolean } | null;
    const { data } = await this.github.graph<{ repository: { before: Blob; after: Blob } }>(account.token,
      `query($owner:String!,$name:String!,$old:String!,$new:String!){repository(owner:$owner,name:$name){
        before:object(expression:$old){...on Blob{text isBinary isTruncated}} after:object(expression:$new){...on Blob{text isBinary isTruncated}}}}`,
      { owner: variables.owner, name: variables.name, old: `${ends.before ?? ends.after}:${input.oldPath}`, new: `${ends.after}:${input.newPath}` });
    const contents = (blob: Blob, expected: boolean) => {
      if (!expected) return "";
      if (typeof blob?.text !== "string" || blob.isBinary || blob.isTruncated) throw new ForgeError("failed", "GitHub can't show that file's contents.");
      return blob.text;
    };
    return {
      oldContents: contents(data.repository.before, input.changeType !== "new" && ends.before !== null),
      newContents: contents(data.repository.after, input.changeType !== "deleted"),
    };
  }

  async filesViewed(owner: Owner, ref: Ref) {
    const { account, variables } = await this.open(owner, ref);
    const files: Array<{ path: string; state: string }> = [];
    const load = async (after: string | null) => {
      const { data } = await this.github.graph<{ repository: { pullRequest: { files: ViewedFiles | null } | null } | null }>(account.token, VIEWED_FILES, { ...variables, after });
      const found = data.repository?.pullRequest?.files;
      for (const file of nodesOf(found)) if (file.viewerViewedState !== "UNVIEWED") files.push({ path: file.path, state: file.viewerViewedState.toLowerCase() });
      return found?.pageInfo.hasNextPage ? found.pageInfo.endCursor : null;
    };
    let after = await load(null);
    for (let page = 1; after && page < MAX_VIEWED_PAGES; page++) after = await load(after);
    return { files, truncated: after !== null };
  }

  async setFilesViewed(owner: Owner, input: T3.PullRequestSetFilesViewedInput) {
    const { account, id } = await this.nodeId(owner, input);
    await inChunks(input.files, 50, (chunk) => {
      const variables = Object.fromEntries(chunk.map((file, index) => [`p${index}`, file.path]));
      return this.github.graph(account.token, `mutation($id:ID!,${chunk.map((_, index) => `$p${index}:String!`).join(",")}){${chunk
        .map((file, index) => `f${index}:${file.viewed ? "markFileAsViewed" : "unmarkFileAsViewed"}(input:{pullRequestId:$id,path:$p${index}}){clientMutationId}`).join(" ")}}`, { id, ...variables });
    });
  }

  private async nodeId(owner: Owner, ref: Ref) {
    const { account, pull } = await this.pull<{ id: string }>(owner, ref, "id", NODE_ID);
    return { account, id: pull.id };
  }

  async runAction(owner: Owner, input: T3.PullRequestActionInput) {
    if (input.stackNumber !== undefined) throw new ForgeError("unsupported", "t3cloud does not act on a whole stack.");
    this.github.forget(owner);
    const { project, account, pull } = await this.pull<RawDetail>(owner, input, "detail", DETAIL);
    const path = `${repositoryPath(project.repository)}/pulls/${input.number}`;
    const { token } = account;
    const mutate = (name: string, extra = "", variables = {}, types = "") =>
      this.github.graph(token, `mutation($id:ID!${types}){${name}(input:{pullRequestId:$id${extra}}){clientMutationId}}`, { id: pull.id, ...variables });
    if (input.expectedHeadSha && input.expectedHeadSha !== pull.headRefOid)
      throw new ForgeError("failed", "The branch has new commits. Look at them and try again.");
    const method = input.mergeMethod === undefined ? undefined : METHODS[input.mergeMethod];
    if (input.mergeMethod !== undefined && !method) throw new ForgeError("unsupported", "GitHub has no such merge method.");
    switch (input.action) {
      case "merge":
        await this.github.rest(token, `${path}/merge`, { method: "PUT", body: { sha: pull.headRefOid, ...(method ? { merge_method: method.toLowerCase() } : {}) } });
        break;
      case "ready": await mutate("markPullRequestReadyForReview"); break;
      case "draft": await mutate("convertPullRequestToDraft"); break;
      case "close": case "reopen":
        await this.github.rest(token, path, { method: "PATCH", body: { state: input.action === "close" ? "closed" : "open" } });
        break;
      case "delete-branch":
        if (pull.isCrossRepository) throw new ForgeError("unsupported", "That branch is in another repository.");
        if (pull.state === "OPEN") throw new ForgeError("failed", "Close or merge the pull request before deleting its branch.");
        await this.github.rest(token, `${repositoryPath(project.repository)}/git/refs/heads/${pull.headRefName.split("/").map(encodeURIComponent).join("/")}`, { method: "DELETE" });
        break;
      case "update-branch":
        await mutate("updatePullRequestBranch", ",expectedHeadOid:$head,updateMethod:$method", { head: pull.headRefOid, method: input.updateMethod === "rebase" ? "REBASE" : "MERGE" }, ",$head:GitObjectID!,$method:PullRequestBranchUpdateMethod!");
        break;
      case "enable-auto-merge":
        await mutate("enablePullRequestAutoMerge", method ? ",mergeMethod:$method" : "", method ? { method } : {}, method ? ",$method:PullRequestMergeMethod!" : "");
        break;
      case "disable-auto-merge": await mutate("disablePullRequestAutoMerge"); break;
      default: throw new ForgeError("unsupported", "t3cloud can't do that to a pull request. Do it on GitHub.");
    }
    this.changed(owner, "mutation", input);
    return input.replyWithSummary ? this.summary(owner, input) : undefined;
  }

  private async write(owner: Owner, ref: Ref, run: (opened: { account: Account; project: ForgeProject; path: string }) => Promise<unknown>) {
    const { project, account } = await this.open(owner, ref);
    await run({ account, project, path: repositoryPath(project.repository) });
    this.changed(owner, "mutation", ref);
  }

  update(owner: Owner, input: T3.PullRequestUpdateInput) {
    return this.write(owner, input, ({ account, path }) => this.github.rest(account.token, `${path}/pulls/${input.number}`, { method: "PATCH", body: {
      ...(input.title === undefined ? {} : { title: input.title }), ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.maintainerCanModify === undefined ? {} : { maintainer_can_modify: input.maintainerCanModify }),
    } }));
  }

  comment(owner: Owner, input: T3.PullRequestCommentInput) {
    return this.write(owner, input, async ({ account, path }) => {
      await this.github.rest(account.token, `${path}/pulls/${input.number}`);
      await this.github.rest(account.token, `${path}/issues/${input.number}/comments`, { body: { body: input.body } });
    });
  }

  updateComment(owner: Owner, input: T3.PullRequestCommentUpdateInput) {
    return this.write(owner, input, async ({ account, project }) => {
      const id = await this.subject(account, project, input, input.commentId);
      const [name, field] = input.kind === "issue-comment" ? ["updateIssueComment", "id"] : ["updatePullRequestReviewComment", "pullRequestReviewCommentId"];
      await this.github.graph(account.token, `mutation($id:ID!,$body:String!){${name}(input:{${field}:$id,body:$body}){clientMutationId}}`, { id, body: input.body });
    });
  }

  submitReview(owner: Owner, input: T3.PullRequestSubmitReviewInput) {
    return this.write(owner, input, async ({ account, path }) => {
      const { head } = await this.github.rest<{ head: { sha: string } }>(account.token, `${path}/pulls/${input.number}`);
      if (input.expectedHeadSha && input.expectedHeadSha !== head.sha) throw new ForgeError("failed", "The branch has new commits. Look at them and send the review again.");
      const at = (position: T3.PullRequestReviewPosition) =>
        position.kind === "deleted" ? { line: position.oldLine, side: "LEFT" }
          : position.kind === "added" ? { line: position.newLine, side: "RIGHT" }
          : position.side === "left" ? { line: position.oldLine, side: "LEFT" } : { line: position.newLine, side: "RIGHT" };
      await this.github.rest(account.token, `${path}/pulls/${input.number}/reviews`, { body: {
        commit_id: head.sha, event: { comment: "COMMENT", approve: "APPROVE", "request-changes": "REQUEST_CHANGES" }[input.verdict],
        ...(input.body.trim() ? { body: input.body } : {}),
        comments: input.comments.map((comment) => {
          const start = comment.startPosition && at(comment.startPosition);
          return { path: comment.path, body: comment.body, ...at(comment.position), ...(start ? { start_line: start.line, start_side: start.side } : {}) };
        }),
      } });
    });
  }

  replyToThread(owner: Owner, input: T3.PullRequestThreadReplyInput) {
    return this.write(owner, input, async ({ account, project }) => {
      const id = await this.subject(account, project, input, input.threadId);
      await this.github.graph(account.token,
        "mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){clientMutationId}}", { id, body: input.body });
    });
  }

  setThreadResolution(owner: Owner, input: T3.PullRequestThreadResolutionInput) {
    return this.write(owner, input, async ({ account, project }) => {
      const id = await this.subject(account, project, input, input.threadId);
      await this.github.graph(account.token, `mutation($id:ID!){${input.resolved ? "resolveReviewThread" : "unresolveReviewThread"}(input:{threadId:$id}){clientMutationId}}`, { id });
    });
  }

  async setReaction(owner: Owner, input: T3.PullRequestReactionInput) {
    const content = reactionContent(input.content);
    if (!content) throw new ForgeError("unsupported", "GitHub has no such reaction.");
    const fallback = input.subjectId === undefined ? (await this.nodeId(owner, input)).id : null;
    await this.write(owner, input, async ({ account, project }) => {
      const id = fallback ?? (await this.subject(account, project, input, input.subjectId!));
      await this.github.react(account.token, id, content, input.reacted);
    });
  }

  async reviewerCandidates(owner: Owner, input: T3.PullRequestReviewerCandidatesInput) {
    const { account, variables } = await this.open(owner, input);
    const { data } = await this.github.graph<{ repository: {
      assignableUsers: Page & { nodes: Array<RawActor> }; pullRequest: { author: RawActor; reviewRequests: RawRow["reviewRequests"] } | null;
    } }>(account.token, `query(${REF},$query:String){repository(owner:$owner,name:$name){assignableUsers(first:100,query:$query){pageInfo{hasNextPage endCursor}nodes{${ACTOR}}}
      pullRequest(number:$number){author{${ACTOR}} reviewRequests(first:50){nodes{${REVIEWER}}}}}}`, { ...variables, query: input.query ?? null });
    const pull = data.repository.pullRequest;
    const asked = requested(pull?.reviewRequests).flatMap((reviewer) => {
      const actor = reviewerActor(reviewer);
      return actor ? [{ ...actor, id: actor.login, kind: reviewer.__typename === "Team" ? "team" : "user", isRequested: true }] : [];
    });
    const known = new Set([...asked.filter(({ kind }) => kind === "user").map(({ login }) => login), toActor(pull?.author)?.login]);
    const others = nodesOf(data.repository.assignableUsers).flatMap((user) => {
      const actor = toActor(user);
      return actor && !known.has(actor.login) ? [{ ...actor, id: actor.login, kind: "user", isRequested: false }] : [];
    });
    return { candidates: [...asked, ...others], truncated: data.repository.assignableUsers.pageInfo.hasNextPage };
  }

  requestReviewers(owner: Owner, input: T3.PullRequestReviewerRequestInput) {
    return this.write(owner, input, ({ account, path }) => this.github.rest(account.token, `${path}/pulls/${input.number}/requested_reviewers`, {
      method: input.requested ? "POST" : "DELETE",
      body: {
        reviewers: input.reviewers.filter(({ kind }) => kind === "user").map(({ id }) => id),
        team_reviewers: input.reviewers.filter(({ kind }) => kind === "team").map(({ id }) => id),
      },
    }));
  }

  async labelCandidates(owner: Owner, ref: Ref) {
    const { account, variables } = await this.open(owner, ref);
    const { data } = await this.github.graph<{ repository: { labels: Page & { nodes: Array<RawLabel | null> }; pullRequest: { labels: Nodes<RawLabel> } | null } }>(account.token,
      `query(${REF}){repository(owner:$owner,name:$name){labels(first:100,orderBy:{field:NAME,direction:ASC}){pageInfo{hasNextPage endCursor}nodes{${LABEL}}} pullRequest(number:$number){labels(first:100){nodes{${LABEL}}}}}}`, variables);
    const applied = toLabels(data.repository.pullRequest?.labels);
    const names = new Set(applied.map(({ name }) => name));
    return {
      candidates: [
        ...applied.map((label) => ({ ...label, isApplied: true })),
        ...toLabels(data.repository.labels).filter(({ name }) => !names.has(name)).map((label) => ({ ...label, isApplied: false })),
      ],
      truncated: data.repository.labels.pageInfo.hasNextPage,
    };
  }

  setLabels(owner: Owner, input: T3.PullRequestLabelChangeInput) {
    return this.write(owner, input, async ({ account, path }) => {
      const labels = `${path}/issues/${input.number}/labels`;
      await this.github.rest(account.token, `${path}/pulls/${input.number}`);
      if (input.applied) await this.github.rest(account.token, labels, { body: { labels: input.labels } });
      else for (const label of input.labels)
        await this.github.rest(account.token, `${labels}/${encodeURIComponent(label)}`, { method: "DELETE" }).catch((error) => {
          if (!(error instanceof ForgeError && error.kind === "not-found")) throw error;
        });
    });
  }

  async filterOptions(owner: Owner, input: T3.PullRequestFilterOptionsInput) {
    const projects = oncePerRepository((await this.listed(owner, input)).filter(({ host }) => host === GITHUB_HOST));
    const none = {
      labels: [] as ReturnType<typeof toLabels>, authors: [] as Array<NonNullable<ReturnType<typeof toActor>>>, references: [] as Array<Record<string, unknown>>, truncated: false,
    };
    if (!projects.length) return none;
    const asked = projects.slice(0, MAX_FILTERED_REPOSITORIES);
    const account = await this.github.account(owner);
    const found = await Promise.all(asked.map(async ({ repository }) => {
      const variables = { ...ownerAndName(repository), query: input.query ?? null };
      if (input.kind === "references") {
        const { data } = await this.github.graph<{ search: Page & { nodes: Array<{ __typename: string; number: number; title: string; state: string } | null> } }>(account.token,
          "query($q:String!){search(type:ISSUE,first:20,query:$q){pageInfo{hasNextPage endCursor}nodes{__typename ...on Issue{number title state}...on PullRequest{number title state}}}}",
          { q: [`repo:${repository}`, "sort:updated-desc", ...searchWords(input.query)].join(" ") });
        return { ...none, truncated: data.search.pageInfo.hasNextPage, references: nodesOf(data.search).map((node) => ({
          reference: `#${node.number}`, kind: node.__typename === "PullRequest" ? "change-request" : "issue", number: node.number, title: node.title, state: toState(node.state),
        })) };
      }
      const field = input.kind === "labels" ? `labels(first:100,query:$query){pageInfo{hasNextPage endCursor}nodes{${LABEL}}}` : `assignableUsers(first:100,query:$query){pageInfo{hasNextPage endCursor}nodes{${ACTOR}}}`;
      const { data } = await this.github.graph<{ repository: { found: Page & { nodes: Array<never> } } }>(account.token,
        `query($owner:String!,$name:String!,$query:String){repository(owner:$owner,name:$name){found:${field}}}`, variables);
      const list = data.repository.found;
      return {
        ...none, truncated: list.pageInfo.hasNextPage,
        ...(input.kind === "labels" ? { labels: toLabels(list) } : { authors: nodesOf<RawActor>(list).flatMap((actor) => toActor(actor) ?? []) }),
      };
    }));
    const unique = <T>(items: T[], key: (item: T) => string) => [...new Map(items.map((item) => [key(item), item])).values()];
    return {
      labels: unique(found.flatMap(({ labels }) => labels), ({ name }) => name.toLowerCase()),
      authors: unique(found.flatMap(({ authors }) => authors), ({ login }) => login),
      references: found.flatMap(({ references }) => references),
      truncated: projects.length > asked.length || found.some(({ truncated }) => truncated),
    };
  }

  async routing(owner: Owner, ref: Ref) {
    const { project, account } = await this.open(owner, ref);
    return { accountId: account.id, host: GITHUB_HOST, provider: "github", viewer: account.login, projectTitle: project.title, workspaceRoot: project.workspaceRoot };
  }

  async routingIdentity(owner: Owner, input: T3.PullRequestRoutingIdentityInput) {
    if (input.host.toLowerCase() !== GITHUB_HOST) throw new ForgeError("unsupported", `t3cloud does not read ${input.host} yet.`);
    const account = await this.github.account(owner);
    return { accountId: account.id, host: GITHUB_HOST, provider: "github", viewer: account.login };
  }
}
