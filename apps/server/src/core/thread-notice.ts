import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

type Shell = typeof OrchestrationV2ThreadShell.Encoded;
type Phase = Extract<RelayAgentActivityState["phase"], "waiting_for_approval" | "waiting_for_input" | "completed" | "failed">;

export interface ThreadNotice {
  readonly key: string;
  readonly phase: Phase;
  readonly since: string;
  readonly updatedAt: string;
  readonly title: string;
  readonly model: string;
}

const MAX_TITLE_LENGTH = 200;
const FINAL: readonly Phase[] = ["completed", "failed"];

export const isFinal = (notice: ThreadNotice | null) => notice !== null && FINAL.includes(notice.phase);

const isOwnThread = ({ lineage }: Shell) =>
  lineage?.relationshipToParent !== "subagent" && lineage?.sideChat !== true && lineage?.workflowStep !== true;

function waiting(shell: Shell): Pick<ThreadNotice, "key" | "phase" | "since"> | null {
  const request = shell.pendingRuntimeRequest;
  if (request && request.kind !== "auth_refresh") {
    const phase = request.kind === "user_input" ? "waiting_for_input" : "waiting_for_approval";
    return { key: `${phase}:${request.id}`, phase, since: String(request.createdAt) };
  }
  const [task] = (shell.pendingBackgroundTasks ?? [])
    .filter(({ needsUserAction }) => needsUserAction === true)
    .sort((a, b) => (b.needsUserActionAt ?? "").localeCompare(a.needsUserActionAt ?? "") || a.taskId.localeCompare(b.taskId));
  if (!task) return null;
  const since = task.needsUserActionAt ?? String(shell.updatedAt);
  return { key: `waiting_for_input:${task.taskId}@${task.needsUserActionAt ?? ""}`, phase: "waiting_for_input", since };
}

const stillWorks = (shell: Shell) =>
  (shell.pendingBackgroundTasks ?? []).some(
    ({ kind, awaited, taskId }) =>
      awaited === true || kind === "subagent" || kind === "background_task" ||
      (kind === "monitor" && shell.latestRunBackgroundWake === true && !taskId.startsWith("pull-request-watch:")),
  );

const finishedWhileSnoozed = ({ snoozedAt, snoozedUntil }: Shell, at: string) =>
  Boolean(snoozedUntil) && at < String(snoozedUntil) && (!snoozedAt || at >= String(snoozedAt));

function finished(shell: Shell): Pick<ThreadNotice, "key" | "phase" | "since"> | null {
  const phase = shell.activityRunStatus ?? shell.status;
  if (phase !== "completed" && phase !== "failed") return null;
  if (shell.delegatedFrom || shell.settledOverride === "settled") return null;
  const since = String(shell.latestRunCompletedAt ?? shell.updatedAt);
  if (phase === "completed" && (shell.latestRunStopRequested || shell.latestRunQuiet || stillWorks(shell) || finishedWhileSnoozed(shell, since)))
    return null;
  return { key: `${phase}:${shell.latestRunId ?? since}`, phase, since };
}

export function noticeOf(thread: Record<string, unknown>): ThreadNotice | null {
  const shell = thread as unknown as Shell;
  if (shell.archivedAt || shell.deletedAt || !isOwnThread(shell)) return null;
  const change = waiting(shell) ?? finished(shell);
  return change && {
    ...change,
    updatedAt: String(shell.updatedAt),
    title: shell.title.trim().slice(0, MAX_TITLE_LENGTH).trim() || "New thread",
    model: shell.modelSelection?.model || "unknown",
  };
}
