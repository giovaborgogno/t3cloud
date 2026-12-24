import type * as T3 from "@t3tools/contracts/issue";
import type { Owner } from "../core/services.ts";
import {
  ForgeError, GITHUB_HOST, oncePerRepository, ownerAndName, quoted, repositoryPath, searchWords,
  type Account, type ForgeProject, type GitHubClient,
} from "./github-client.ts";
import {
  ACTOR, COMMENT, LABEL, REACTIONS, nodesOf, reactionContent, toActor, toComment, toLabels, toReactions, toState,
  type Nodes, type RawActor, type RawComment, type RawLabel,
} from "./github-json.ts";

type Scope = Pick<T3.IssueScopeRef, "projectId" | "tracker" | "host" | "scope">;
type Ref = Scope & Pick<T3.IssueRef, "key">;
type State = { category: "open" | "closed"; name: string; closeReason?: string };
type Backwards<T> = { totalCount: number; pageInfo: { hasPreviousPage: boolean; startCursor: string | null }; nodes: Array<T | null> };
type Source = { __typename: string; number: number; title: string; url: string; state: string; isDraft?: boolean; repository: { nameWithOwner: string } };

interface RawIssue {
  number: number; title: string; url: string; state: string; stateReason: string | null; createdAt: string; updatedAt: string; closedAt: string | null;
  author: RawActor; assignees: Nodes<RawActor>; labels: Nodes<RawLabel>; comments: { totalCount: number };
}

interface RawEvent {
  __typename: string; id: string; createdAt: string; actor: RawActor;
  label?: { name: string } | null; assignee?: { login?: string } | null; currentTitle?: string; source?: Source | null;
}

interface RawDetail extends Omit<RawIssue, "comments"> {
  id: string; body: string; viewerCanUpdate: boolean; viewerCanClose: boolean; viewerCanReopen: boolean;
  reactionGroups: RawComment["reactionGroups"]; comments: Backwards<RawComment>; timelineItems: Nodes<RawEvent>; closedByPullRequestsReferences: Nodes<Source>;
}

const ISSUE = `number title url state stateReason createdAt updatedAt closedAt author{${ACTOR}} assignees(first:20){nodes{${ACTOR}}} labels(first:20){nodes{${LABEL}}}`;
const SCOPE = "$owner:String!,$name:String!";
const SOURCE = "number title url state repository{nameWithOwner}";
const PAGE = `comments(last:50,before:$before){totalCount pageInfo{hasPreviousPage startCursor}nodes{${COMMENT}}}`;
const DETAIL = `query(${SCOPE},$number:Int!,$before:String){repository(owner:$owner,name:$name){viewerPermission issue(number:$number){${ISSUE}
  id body viewerCanUpdate viewerCanClose viewerCanReopen ${REACTIONS} ${PAGE}
  closedByPullRequestsReferences(first:20,includeClosedPrs:true){nodes{__typename ${SOURCE} isDraft}}
  timelineItems(last:100,itemTypes:[CLOSED_EVENT,REOPENED_EVENT,LABELED_EVENT,UNLABELED_EVENT,ASSIGNED_EVENT,UNASSIGNED_EVENT,RENAMED_TITLE_EVENT,CROSS_REFERENCED_EVENT]){nodes{__typename
    ...on ClosedEvent{id createdAt actor{${ACTOR}}} ...on ReopenedEvent{id createdAt actor{${ACTOR}}}
    ...on LabeledEvent{id createdAt actor{${ACTOR}} label{name}} ...on UnlabeledEvent{id createdAt actor{${ACTOR}} label{name}}
    ...on AssignedEvent{id createdAt actor{${ACTOR}} assignee{...on User{login}...on Bot{login}}} ...on UnassignedEvent{id createdAt actor{${ACTOR}} assignee{...on User{login}...on Bot{login}}}
    ...on RenamedTitleEvent{id createdAt actor{${ACTOR}} currentTitle}
    ...on CrossReferencedEvent{id createdAt actor{${ACTOR}} source{__typename ...on Issue{${SOURCE}}...on PullRequest{${SOURCE} isDraft}}}}}}}}`;
const COMMENTS = `query(${SCOPE},$number:Int!,$before:String){repository(owner:$owner,name:$name){issue(number:$number){${PAGE}}}}`;
const SUBJECT = "query($id:ID!){node(id:$id){...on IssueComment{issue{number repository{nameWithOwner}}}}}";
const CANDIDATES = `query(${SCOPE},$query:String){repository(owner:$owner,name:$name){labels(first:100,orderBy:{field:NAME,direction:ASC}){pageInfo{hasNextPage}nodes{${LABEL}}}
  assignableUsers(first:100,query:$query){pageInfo{hasNextPage}nodes{${ACTOR}}}}}`;
const TEMPLATES = `query(${SCOPE}){repository(owner:$owner,name:$name){isBlankIssuesEnabled issueTemplates{filename name about title body labels(first:20){nodes{name}} assignees(first:20){nodes{login}}}}}`;

const TRACKER = "github";
const CAPABILITIES = {
  create: true, edit: true, comment: true, labels: true, assignees: true, reactions: true, templates: true, linkedPullRequests: true, events: true, search: true,
};
const OPEN: State = { category: "open", name: "Open" };
const COMPLETED: State = { category: "closed", name: "Completed", closeReason: "completed" };
const NOT_PLANNED: State = { category: "closed", name: "Not planned", closeReason: "not-planned" };
const DUPLICATE: State = { category: "closed", name: "Duplicate", closeReason: "duplicate" };
const STATES = [OPEN, COMPLETED, NOT_PLANNED, DUPLICATE];
const CAN_TRIAGE = new Set(["ADMIN", "MAINTAIN", "WRITE", "TRIAGE"]);
const INVOLVEMENT = { assigned: "assignee", authored: "author", mentioned: "mentions" };

function issueState(state: string, reason: string | null): State {
  if (state !== "CLOSED") return OPEN;
  return STATES.find((known) => known.closeReason === reason?.toLowerCase().replace("_", "-")) ?? { category: "closed", name: "Closed" };
}

function issueNumber(key: string) {
  const number = Number(key);
  if (!/^\d{1,9}$/.test(key) || number < 1) throw new ForgeError("not-found", `GitHub has no issue ${key}.`);
  return number;
}

const summaryOf = (project: ForgeProject, raw: RawIssue | RawDetail) => ({
  tracker: TRACKER, host: GITHUB_HOST, scope: project.repository, key: String(raw.number), displayKey: `#${raw.number}`,
  title: raw.title, url: raw.url, author: toActor(raw.author), state: issueState(raw.state, raw.stateReason),
  createdAt: raw.createdAt, updatedAt: raw.updatedAt, closedAt: raw.closedAt,
  assignees: nodesOf(raw.assignees).flatMap((actor) => toActor(actor) ?? []), labels: toLabels(raw.labels), commentCount: raw.comments.totalCount,
});

function eventOf(raw: RawEvent) {
  const event = (kind: string, detail: string | null | undefined = null) => ({ id: raw.id, kind, actor: toActor(raw.actor), createdAt: raw.createdAt, detail: detail?.trim() || null });
  switch (raw.__typename) {
    case "ClosedEvent": return event("closed");
    case "ReopenedEvent": return event("reopened");
    case "LabeledEvent": return event("labeled", raw.label?.name);
    case "UnlabeledEvent": return event("unlabeled", raw.label?.name);
    case "AssignedEvent": return event("assigned", raw.assignee?.login);
    case "UnassignedEvent": return event("unassigned", raw.assignee?.login);
    case "RenamedTitleEvent": return event("renamed", raw.currentTitle);
    case "CrossReferencedEvent": {
      const { source } = raw;
      if (!source?.number) return event("referenced");
      const repository = source.repository.nameWithOwner;
      return {
        ...event("referenced", `${repository}#${source.number}`),
        reference: { repository, number: source.number, kind: source.__typename === "PullRequest" ? "pull-request" : "issue", url: source.url },
      };
    }
    default: return null;
  }
}

function linkedPullRequests(raw: RawDetail) {
  const mentions = nodesOf(raw.timelineItems).flatMap(({ source }) => (source?.__typename === "PullRequest" ? [{ source, closesIssue: false }] : []));
  const closing = nodesOf(raw.closedByPullRequestsReferences).map((source) => ({ source, closesIssue: true }));
  return [...new Map([...mentions, ...closing].map(({ source, closesIssue }) => [`${source.repository.nameWithOwner.toLowerCase()}#${source.number}`, {
    repository: source.repository.nameWithOwner, number: source.number, title: source.title, url: source.url,
    state: toState(source.state), isDraft: source.isDraft === true, closesIssue,
  }])).values()];
}

export class Issues {
  constructor(private readonly github: GitHubClient) {}

  private async open(owner: Owner, scope: Scope) {
    if (scope.tracker !== TRACKER) throw new ForgeError("unsupported", `t3cloud does not read ${scope.tracker} issues yet.`);
    const project = await this.github.project(owner, { projectId: scope.projectId, repository: scope.scope, host: scope.host ?? GITHUB_HOST });
    const account = await this.github.account(owner);
    return { project, account, variables: ownerAndName(project.repository), path: repositoryPath(project.repository) };
  }

  async list(owner: Owner, input: T3.IssueListInput) {
    const excluded = new Set<string>(input.excludeProjectIds);
    const projects = (await this.github.projects(owner)).filter((project) =>
      !excluded.has(project.id) && (!input.projectId || project.id === input.projectId) && (!input.host || project.host === input.host.toLowerCase()));
    const onGitHub = projects.filter(({ host }) => host === GITHUB_HOST);
    const account = onGitHub.length ? await this.github.accountIfConnected(owner) : null;
    const repositories = oncePerRepository(onGitHub);
    const result = {
      viewers: account && input.involvement && input.involvement !== "all" ? { [GITHUB_HOST]: account.login } : {},
      trackers: onGitHub.length ? [{
        tracker: TRACKER, host: GITHUB_HOST, projectCount: onGitHub.length, capabilities: account ? CAPABILITIES : null,
        configured: account !== null, detail: account ? null : this.github.requirement,
      }] : [],
      entries: [] as Array<ReturnType<typeof summaryOf> & { projectId: string; projectTitle: string }>,
      errors: [] as Array<{ projectId: string; projectTitle: string; message: string }>,
      nextCursors: {} as Record<string, string>,
      scopes: repositories.map((project) => ({ projectId: project.id, tracker: TRACKER, host: GITHUB_HOST, scope: project.repository })),
    };
    if (!account) return result;
    const sort = input.sort ?? "updated";
    if (input.refresh) this.github.forget(owner);
    const { rows, errors, nextCursors } = await this.github.search<RawIssue>(account, repositories, {
      fields: `...on Issue{${ISSUE} comments{totalCount}}`, limit: input.limit, cursors: input.cursors,
      queryFor: (repository) => this.searchQuery(repository, account, input, sort),
    });
    const entries = rows.map(({ project, row }) => ({ ...summaryOf(project, row), projectId: project.id, projectTitle: project.title }));
    const by = sort === "created" ? "createdAt" : "updatedAt";
    return { ...result, entries: entries.sort((a, b) => b[by].localeCompare(a[by])), errors, nextCursors };
  }

  private searchQuery(repository: string, account: Account, input: T3.IssueListInput, sort: string) {
    return [
      "is:issue", `repo:${repository}`, ...(input.state === "all" ? [] : [`is:${input.state}`]),
      ...(input.involvement && input.involvement !== "all" ? [`${INVOLVEMENT[input.involvement]}:${account.login}`] : []),
      ...(input.labels ?? []).map((label) => `label:${quoted(label)}`), ...(input.assignee ? [`assignee:${quoted(input.assignee)}`] : []),
      `sort:${sort}-desc`, ...searchWords(input.query),
    ].join(" ");
  }

  async summaries(owner: Owner, input: T3.IssueSummariesInput) {
    const { project, account, variables } = await this.open(owner, input);
    const numbers = input.keys.filter((key) => /^\d{1,9}$/.test(key)).map(Number).filter((number) => number > 0);
    if (!numbers.length) return [];
    const query = `query(${SCOPE},${numbers.map((_, index) => `$n${index}:Int!`).join(",")}){repository(owner:$owner,name:$name){${numbers
      .map((_, index) => `i${index}:issue(number:$n${index}){${ISSUE} comments{totalCount}}`).join(" ")}}}`;
    const { data } = await this.github.read(account, ["summaries", project.repository.toLowerCase(), numbers], () =>
      this.github.graph<{ repository: Record<string, RawIssue | null> | null }>(account.token, query, {
        ...variables, ...Object.fromEntries(numbers.map((number, index) => [`n${index}`, number])),
      }, true));
    return Object.values(data.repository ?? {}).flatMap((raw) => (raw ? [summaryOf(project, raw)] : []));
  }

  async detail(owner: Owner, input: T3.IssueDetailInput) {
    const { project, account, variables } = await this.open(owner, input);
    const number = issueNumber(input.key);
    if (input.refresh) this.github.forget(owner);
    const { data } = await this.github.read(account, ["issue", project.repository.toLowerCase(), number], () =>
      this.github.graph<{ repository: { viewerPermission: string | null; issue: RawDetail | null } | null }>(account.token, DETAIL, { ...variables, number, before: null }));
    const raw = data.repository?.issue;
    if (!raw) throw new ForgeError("not-found", `${project.repository} has no issue #${number}.`);
    const triage = CAN_TRIAGE.has(data.repository?.viewerPermission ?? "");
    return {
      ...summaryOf(project, raw), projectId: input.projectId, projectTitle: project.title, writable: true, capabilities: CAPABILITIES,
      viewerPermissions: { setState: raw.state === "CLOSED" ? raw.viewerCanReopen : raw.viewerCanClose, comment: true, edit: raw.viewerCanUpdate, labels: triage, assignees: triage },
      states: STATES, viewer: account.login, body: raw.body, reactions: toReactions(raw.reactionGroups, account.login),
      ...this.commentPage(raw.comments, account), events: nodesOf(raw.timelineItems).flatMap((event) => eventOf(event) ?? []), linkedPullRequests: linkedPullRequests(raw),
    };
  }

  private commentPage(raw: Backwards<RawComment>, account: Account) {
    return {
      comments: nodesOf(raw).map((comment) => {
        const { editedAt: _, canEdit: __, ...rest } = toComment(comment, account.login);
        return rest;
      }),
      commentsCursor: raw.pageInfo.hasPreviousPage ? raw.pageInfo.startCursor : null,
    };
  }

  async comments(owner: Owner, input: T3.IssueCommentsPageInput) {
    const { account, variables } = await this.open(owner, input);
    const { data } = await this.github.graph<{ repository: { issue: { comments: Backwards<RawComment> } | null } | null }>(account.token, COMMENTS,
      { ...variables, number: issueNumber(input.key), before: input.cursor });
    if (!data.repository?.issue) throw new ForgeError("not-found", `GitHub has no issue ${input.key}.`);
    const { comments, commentsCursor } = this.commentPage(data.repository.issue.comments, account);
    return { comments, nextCursor: commentsCursor };
  }

  async templates(owner: Owner, scope: Scope) {
    const { project, account, variables } = await this.open(owner, scope);
    type Template = { filename: string; name: string; about: string | null; title: string | null; body: string | null; labels: Nodes<{ name: string }>; assignees: Nodes<{ login: string }> };
    const { data } = await this.github.read(account, ["templates", project.repository.toLowerCase()], () =>
      this.github.graph<{ repository: { isBlankIssuesEnabled: boolean; issueTemplates: Template[] | null } }>(account.token, TEMPLATES, variables));
    return {
      blankIssuesEnabled: data.repository.isBlankIssuesEnabled,
      templates: (data.repository.issueTemplates ?? []).map((template) => ({
        key: template.filename, name: template.name, about: template.about ?? "", title: template.title ?? "", body: template.body ?? "",
        labels: nodesOf(template.labels).map(({ name }) => name), assignees: nodesOf(template.assignees).map(({ login }) => login),
      })),
    };
  }

  async candidates(owner: Owner, input: T3.IssueCandidatesInput) {
    const { account, variables } = await this.open(owner, input);
    type Listed<T> = { pageInfo: { hasNextPage: boolean }; nodes: Array<T | null> };
    const { data } = await this.github.graph<{ repository: { labels: Listed<RawLabel>; assignableUsers: Listed<NonNullable<RawActor>> } }>(account.token, CANDIDATES,
      { ...variables, query: input.query?.trim() || null });
    const { labels, assignableUsers } = data.repository;
    return {
      labels: toLabels(labels), assignees: nodesOf(assignableUsers).flatMap((user) => {
        const actor = toActor(user);
        return actor ? [{ ...actor, id: actor.login }] : [];
      }),
      assigneeSearch: assignableUsers.pageInfo.hasNextPage || Boolean(input.query?.trim()), truncated: labels.pageInfo.hasNextPage || assignableUsers.pageInfo.hasNextPage,
    };
  }

  async create(owner: Owner, input: T3.IssueCreateInput) {
    const { account, path } = await this.open(owner, input);
    const created = await this.github.rest<{ number: number; html_url: string }>(account.token, `${path}/issues`, {
      body: { title: input.title, body: input.body, labels: input.labels, assignees: input.assignees },
    });
    this.github.forget(owner);
    return { key: String(created.number), displayKey: `#${created.number}`, url: created.html_url };
  }

  private async write(owner: Owner, input: Ref, run: (issue: { account: Account; project: ForgeProject; path: string }) => Promise<unknown>) {
    const { account, project, path } = await this.open(owner, input);
    const issue = `${path}/issues/${issueNumber(input.key)}`;
    const found = await this.github.rest<{ pull_request?: object }>(account.token, issue);
    if (found.pull_request) throw new ForgeError("not-found", `#${input.key} is a pull request, not an issue.`);
    await run({ account, project, path: issue });
    this.github.forget(owner);
  }

  async comment(owner: Owner, input: T3.IssueCommentInput) {
    if (!input.body.trim()) throw new ForgeError("failed", "Write a comment first.");
    if (input.audience === "internal") throw new ForgeError("unsupported", "GitHub has no internal comments.");
    await this.write(owner, input, ({ account, path }) => this.github.rest(account.token, `${path}/comments`, { body: { body: input.body } }));
  }

  async update(owner: Owner, input: T3.IssueUpdateInput) {
    const { title, body, labels, assignees } = input;
    const changes = Object.fromEntries(Object.entries({ title, body, labels, assignees }).filter(([, value]) => value !== undefined));
    if (!Object.keys(changes).length) throw new ForgeError("failed", "There is nothing to change.");
    await this.write(owner, input, ({ account, path }) => this.github.rest(account.token, path, { method: "PATCH", body: changes }));
  }

  async setState(owner: Owner, input: T3.IssueSetStateInput) {
    const state = STATES.find(({ name }) => name === input.state);
    if (!state) throw new ForgeError("failed", `GitHub has no issue state "${input.state}".`);
    await this.write(owner, input, ({ account, path }) => this.github.rest(account.token, path, { method: "PATCH", body: {
      state: state.category, ...(state.closeReason ? { state_reason: state.closeReason.replace("-", "_") } : {}),
    } }));
  }

  async react(owner: Owner, input: T3.IssueReactionInput) {
    const content = reactionContent(input.content);
    if (!content) throw new ForgeError("unsupported", "GitHub has no such reaction.");
    const { account, project, variables } = await this.open(owner, input);
    const number = issueNumber(input.key);
    let id = input.subjectId;
    if (id) {
      const { data } = await this.github.graph<{ node: { issue?: { number: number; repository: { nameWithOwner: string } } } | null }>(account.token, SUBJECT, { id });
      const issue = data.node?.issue;
      if (issue?.number !== number || issue.repository.nameWithOwner.toLowerCase() !== project.repository.toLowerCase())
        throw new ForgeError("not-found", "That comment is not part of this issue.");
    } else {
      const { data } = await this.github.graph<{ repository: { issue: { id: string } } }>(account.token, `query(${SCOPE},$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){id}}}`, { ...variables, number });
      id = data.repository.issue.id;
    }
    await this.github.react(account.token, id, content, input.reacted);
    this.github.forget(owner);
  }
}
