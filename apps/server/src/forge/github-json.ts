export type Nodes<T> = { nodes?: Array<T | null> | null } | null | undefined;
export type RawActor = { __typename?: string; login: string; name?: string | null; avatarUrl?: string | null } | null | undefined;
export type RawLabel = { name: string; color?: string | null; description?: string | null };
type RawReactions = Array<{ content: string; viewerHasReacted: boolean; reactors: { totalCount: number; nodes?: Array<{ login?: string } | null> | null } }> | null | undefined;
export type RawComment = {
  id: string; body?: string | null; createdAt: string; lastEditedAt?: string | null; url?: string | null;
  author?: RawActor; viewerCanUpdate?: boolean; reactionGroups?: RawReactions;
};
export type RawCheck = {
  __typename: string; name?: string; status?: string; conclusion?: string | null; title?: string | null; detailsUrl?: string | null;
  context?: string; state?: string; description?: string | null; targetUrl?: string | null; isRequired?: boolean;
  startedAt?: string | null; completedAt?: string | null;
  checkSuite?: { workflowRun?: { event: string; runNumber: number; workflow: { id: string; name: string } } | null } | null;
};
type CheckStatus = "pending" | "action-required" | "success" | "failure" | "skipped" | "neutral" | "cancelled";

export const ACTOR = "__typename login avatarUrl ...on User{name}";
export const REACTIONS = "reactionGroups{content viewerHasReacted reactors(first:10){totalCount nodes{...on User{login}...on Bot{login}...on Organization{login}}}}";
export const COMMENT = `id body createdAt lastEditedAt url viewerCanUpdate author{${ACTOR}} ${REACTIONS}`;
export const LABEL = "name color description";
export const checksQuery = (after = "") => `statusCheckRollup{state contexts(first:100${after}){pageInfo{hasNextPage endCursor}nodes{__typename
  ...on CheckRun{name status conclusion title detailsUrl startedAt completedAt isRequired(pullRequestNumber:$number) checkSuite{workflowRun{event runNumber workflow{id name}}}}
  ...on StatusContext{context state description targetUrl isRequired(pullRequestNumber:$number)}}}}`;

const text = (value: string | null | undefined) => value?.trim() || null;

export function nodesOf<T>(connection: Nodes<T>): T[] {
  return (connection?.nodes ?? []).filter((node): node is NonNullable<typeof node> => node !== null) as T[];
}

export function toActor(raw: RawActor) {
  const login = text(raw?.login);
  return login ? {
    login, name: text(raw?.name), avatarUrl: text(raw?.avatarUrl),
    ...(raw?.__typename === "Bot" ? { isBot: true } : {}),
  } : null;
}

export const toLabels = (raw: Nodes<RawLabel>) =>
  nodesOf(raw).map((label) => ({ name: label.name, color: text(label.color), description: text(label.description) }));

const REACTION_NAMES: Record<string, string> = {
  THUMBS_UP: "thumbs-up", THUMBS_DOWN: "thumbs-down", LAUGH: "laugh", HOORAY: "hooray",
  CONFUSED: "confused", HEART: "heart", ROCKET: "rocket", EYES: "eyes",
};

export const reactionContent = (name: string) => Object.entries(REACTION_NAMES).find(([, value]) => value === name)?.[0] ?? null;

export const toReactions = (groups: RawReactions, viewer: string) =>
  (groups ?? []).flatMap((group) => {
    const content = REACTION_NAMES[group.content];
    if (!content || group.reactors.totalCount < 1) return [];
    return [{
      content, count: group.reactors.totalCount, viewerHasReacted: group.viewerHasReacted,
      actors: (group.reactors.nodes ?? []).flatMap((actor) => (actor?.login && !(group.viewerHasReacted && actor.login === viewer) ? [actor.login] : [])),
    }];
  });

export const toState = (state: string) => (state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : "open");

function checkStatus(raw: RawCheck): CheckStatus {
  if (raw.status && raw.status !== "COMPLETED") return "pending";
  switch (raw.conclusion ?? raw.state) {
    case "SUCCESS": return "success";
    case "ACTION_REQUIRED": return "action-required";
    case "FAILURE": case "ERROR": case "TIMED_OUT": case "STARTUP_FAILURE": return "failure";
    case "CANCELLED": return "cancelled";
    case "SKIPPED": return "skipped";
    case "PENDING": case "EXPECTED": return "pending";
    default: return "neutral";
  }
}

export function toChecks(raw: readonly RawCheck[]) {
  const newest = new Map<string, { run: number; at: string; check: { name: string; status: CheckStatus; description: string | null; url: string | null; required?: boolean } }>();
  for (const entry of raw) {
    const name = text(entry.name) ?? text(entry.context);
    if (!name) continue;
    const status = checkStatus(entry);
    const workflow = entry.checkSuite?.workflowRun;
    const key = `${workflow?.workflow.id ?? ""}\u0000${workflow?.event ?? ""}\u0000${name}`;
    const run = workflow?.runNumber ?? 0;
    const at = status === "pending" ? "9999" : (entry.completedAt ?? entry.startedAt ?? "");
    const known = newest.get(key);
    if (known && (known.run > run || (known.run === run && known.at > at))) continue;
    newest.set(key, { run, at, check: {
      name, status, description: text(entry.title) ?? text(entry.description), url: text(entry.detailsUrl) ?? text(entry.targetUrl),
      ...(typeof entry.isRequired === "boolean" ? { required: entry.isRequired } : {}),
    } });
  }
  return [...newest.values()].map(({ check }) => check);
}

export const toChecksState = (rollup: string | null | undefined) =>
  rollup === "SUCCESS" ? "passing" : rollup === "FAILURE" || rollup === "ERROR" ? "failing" : rollup ? "pending" : null;

export function toReviewDecision(decision: string | null | undefined) {
  return decision === "APPROVED" ? "approved" : decision === "CHANGES_REQUESTED" ? "changes-requested" : decision === "REVIEW_REQUIRED" ? "review-required" : null;
}

export const toMergeability = (value: string) => (value === "MERGEABLE" ? "mergeable" : value === "CONFLICTING" ? "conflicting" : "unknown");

export function toComment(raw: RawComment, viewer: string) {
  return {
    id: raw.id, author: toActor(raw.author), body: raw.body ?? "", createdAt: raw.createdAt, editedAt: raw.lastEditedAt ?? null,
    url: text(raw.url), reactions: toReactions(raw.reactionGroups, viewer), canEdit: raw.viewerCanUpdate === true,
  };
}
