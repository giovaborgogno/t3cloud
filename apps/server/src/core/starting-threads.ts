import { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import type { Owner } from "./services.ts";
import type { ShellHub } from "./shell.ts";

export type Launch = Readonly<Record<string, unknown>>;

interface NewThread {
  readonly id: string;
  readonly organizationId: string;
  readonly ownerUserId: string;
  readonly projectId: string;
  readonly createdAt: Date;
}

interface StartingThread extends Owner {
  readonly shell: Record<string, unknown>;
  readonly inSandbox: PromiseWithResolvers<void>;
}

const fitsT3 = Schema.decodeUnknownOption(
  Schema.toCodecJson(OrchestrationV2ThreadShell) as unknown as Schema.Codec<unknown, unknown>,
);

export function startingShell({ id, projectId, createdAt }: NewThread, launch: Launch) {
  const at = createdAt.toISOString();
  const shell = {
    createdBy: "user",
    creationSource: launch.creationSource ?? "web",
    id,
    projectId,
    title: launch.title,
    providerInstanceId: (launch.modelSelection as { instanceId?: unknown } | undefined)?.instanceId,
    modelSelection: launch.modelSelection,
    runtimeMode: launch.runtimeMode,
    interactionMode: launch.interactionMode,
    branch: null,
    worktreePath: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    activityRunStatus: "preparing",
    status: "preparing",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
  };
  return fitsT3(shell)._tag === "Some" ? shell : null;
}

export class StartingThreads {
  private readonly threads = new Map<string, StartingThread>();

  constructor(private readonly shells: ShellHub) {}

  add(thread: NewThread, launch: Launch) {
    const shell = startingShell(thread, launch);
    if (!shell) return;
    const { organizationId, ownerUserId: userId } = thread;
    this.threads.set(thread.id, { organizationId, userId, shell, inSandbox: Promise.withResolvers() });
    this.shells.publish(organizationId, { kind: "thread.updated", location: "active", thread: shell });
  }

  shellsOf({ organizationId, userId }: Owner) {
    return [...this.threads.values()]
      .filter((thread) => thread.organizationId === organizationId && thread.userId === userId)
      .map(({ shell }) => shell);
  }

  untilInSandbox(threadId: string) {
    return this.threads.get(threadId)?.inSandbox.promise ?? null;
  }

  reachedSandbox(threadId: string) {
    this.threads.get(threadId)?.inSandbox.resolve();
  }

  remove(threadId: string) {
    this.reachedSandbox(threadId);
    this.threads.delete(threadId);
  }
}
