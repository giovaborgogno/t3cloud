import type { OrchestrationV2PendingBackgroundTask, OrchestrationV2PendingRuntimeRequestSummary } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

export type ShellItem = Record<string, unknown> & { readonly kind: string };

const KEPT_THREAD_FIELDS = [
  "createdBy",
  "creationSource",
  "id",
  "projectId",
  "providerInstanceId",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "branch",
  "worktreePath",
  "lineage",
  "forkedFrom",
  "status",
  "hasActionableProposedPlan",
  "itemCount",
  "visibleItemCount",
  "createdAt",
  "updatedAt",
  "archivedAt",
  "settledOverride",
  "settledAt",
  "deletedAt",
  "latestUserMessageAt",
  "pinnedAt",
  "pinOrderKey",
  "activeOrderKey",
  "activeOrderAt",
  "snoozedUntil",
  "snoozedAt",
  "unsettledAt",
  "autoSettleDisabledAt",
  "lastVisitedAt",
  "linkedPullRequest",
  "branchPullRequest",
  "issues",
  "pullRequests",
] as const;

export function storableShell(shell: Record<string, unknown>, keepsProcesses: boolean) {
  const kept: Record<string, unknown> = {};
  for (const field of KEPT_THREAD_FIELDS) if (field in shell) kept[field] = shell[field];
  return {
    ...kept,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    pendingRuntimeRequest: keepsProcesses && waitsForPerson(shell) ? summaryOf(shell.pendingRuntimeRequest as PendingRequest) : null,
    latestVisibleMessage: null,
    status: shell.activeRunId ? "idle" : (shell.status ?? "idle"),
  };
}

type BackgroundTask = Pick<OrchestrationV2PendingBackgroundTask, "kind" | "awaited">;

export const waitsForBackgroundWork = ({ pendingBackgroundTasks }: { readonly pendingBackgroundTasks?: unknown }) =>
  ((pendingBackgroundTasks ?? []) as readonly BackgroundTask[]).some(
    ({ kind, awaited }) => awaited === true || kind === "subagent" || kind === "background_task",
  );

type PendingRequest = OrchestrationV2PendingRuntimeRequestSummary;

const ANSWERED_INSIDE_THE_SANDBOX: readonly PendingRequest["kind"][] = ["user_input", "command", "file-read", "file-change", "permission"];

const summaryOf = ({ id, kind, createdAt, blocking, userOnly }: PendingRequest) => ({ id, kind, createdAt, blocking, ...(userOnly && { userOnly }) });

export function waitsForPerson(shell: { readonly pendingRuntimeRequest?: unknown; readonly runningSubagentCount?: unknown }) {
  const request = shell.pendingRuntimeRequest as PendingRequest | null | undefined;
  return Boolean(request?.blocking) && ANSWERED_INSIDE_THE_SANDBOX.includes(request!.kind) && !shell.runningSubagentCount;
}

export class ShellHub {
  readonly configuration = Effect.runSync(PubSub.unbounded<{ organizationId: string; userId?: string; settings?: true }>());

  configChanged(organizationId: string, userId?: string) {
    Effect.runSync(PubSub.publish(this.configuration, { organizationId, userId }));
  }

  settingsChanged(organizationId: string, userId: string) {
    Effect.runSync(PubSub.publish(this.configuration, { organizationId, userId, settings: true }));
  }

  private readonly start = Date.now();
  private readonly sequences = new Map<string, number>();
  private readonly hubs = new Map<string, PubSub.PubSub<ShellItem>>();

  current(organizationId: string) {
    return this.sequences.get(organizationId) ?? this.start;
  }

  next(organizationId: string) {
    const sequence = this.current(organizationId) + 1;
    this.sequences.set(organizationId, sequence);
    return sequence;
  }

  private hub(organizationId: string) {
    let hub = this.hubs.get(organizationId);
    if (!hub) {
      hub = Effect.runSync(PubSub.unbounded<ShellItem>());
      this.hubs.set(organizationId, hub);
    }
    return hub;
  }

  publish(organizationId: string, ...items: Omit<ShellItem, "sequence">[]) {
    for (const item of items) {
      const sequence = this.next(organizationId);
      Effect.runSync(PubSub.publish(this.hub(organizationId), { ...item, sequence } as unknown as ShellItem));
    }
    if (items.some((item) => item.kind === "project.updated" || item.kind === "project.removed")) this.configChanged(organizationId);
  }

  subscribe(organizationId: string, snapshot: () => Promise<ShellItem>) {
    const hub = this.hub(organizationId);
    return Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(hub);
        const first = yield* Effect.promise(snapshot);
        const floor = Number((first.snapshot as { snapshotSequence: number }).snapshotSequence);
        return Stream.concat(
          Stream.fromIterable<ShellItem>([first, { kind: "synchronized" }]),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((item) => typeof item.sequence !== "number" || item.sequence > floor),
          ),
        );
      }),
    );
  }
}
