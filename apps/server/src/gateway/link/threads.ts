import { createHash } from "node:crypto";
import { errorText } from "@t3cloud/contract";
import type { Fleet } from "../../core/fleet.ts";
import { KeyedQueue } from "../../core/keyed-queue.ts";
import { defaultProject, projectsOf, resolveProject } from "../../core/projects.ts";
import type { Services } from "../../core/services.ts";
import type { LinkSession } from "../connections.ts";
import { providerCatalog } from "../providers.ts";
import type { Gateway } from "../rpc.ts";
import { capabilities, defaultModel } from "./catalog.ts";
import { LinkFailure } from "./failure.ts";
import { applyHandedOffWork, checkOutBase, type HandedOffWork } from "./handoff-git.ts";
import { limitsHeader, modesWithin, type Limits } from "./limits.ts";
import { threadAddress } from "./protocol.ts";
import type { SandboxMcp, ToolAnswer } from "./sandbox-mcp.ts";
import type { LinkUploads } from "./uploads.ts";

export interface Caller {
  readonly link: LinkSession;
  readonly limits: Limits;
  readonly headers: Record<string, string>;
}

type Input = Record<string, unknown>;

const record = (value: unknown): Input | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Input) : null);
const text = (value: unknown) => (typeof value === "string" && value ? value : null);
const digest = (...parts: string[]) => createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32);

const hasContent = (value: unknown) => value !== undefined && value !== null && value !== false && !(Array.isArray(value) && value.length === 0);

function refuseUnsupported(input: Input, reasons: Record<string, string>) {
  for (const [field, reason] of Object.entries(reasons)) if (hasContent(input[field])) throw new LinkFailure("invalid_request", reason);
}

function parsed<Answer>(answer: ToolAnswer) {
  const value = JSON.parse(answer.text) as Answer & { code?: string; message?: string };
  if (answer.isError) throw new LinkFailure((value.code ?? "orchestration_error") as never, value.message ?? "The thread's sandbox refused the call.");
  return value;
}

export class LinkThreads {
  private readonly queue = new KeyedQueue();

  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
    private readonly gateway: Gateway,
    private readonly sandboxes: SandboxMcp,
    private readonly uploads: LinkUploads,
  ) {}

  headersFor(caller: Caller) {
    return { ...caller.headers, "t3-mode-limit": limitsHeader(caller.limits) };
  }

  private catalog(link: LinkSession, environmentId?: string) {
    return providerCatalog(this.svc, this.fleet, link, environmentId);
  }

  async capabilities({ link, limits }: Caller, input: Input) {
    return capabilities(await this.catalog(link), limits, text(input.search) ?? "");
  }

  async project(link: LinkSession, projectId: unknown) {
    const project = (await this.projects(link)).find(({ id }) => id === projectId);
    if (!project) throw new LinkFailure("invalid_request", "The project was not found.");
    return project;
  }

  async projects(link: LinkSession) {
    return (await projectsOf(this.svc, link.organizationId)).map((project) => ({ ...project, deletedAt: null }));
  }

  requestedThreadId(link: LinkSession, clientRequestId: unknown) {
    return text(clientRequestId) ? `link-${digest(link.connectionId, String(clientRequestId))}` : crypto.randomUUID();
  }

  private async ownProject(link: LinkSession, projectId: string) {
    const project = await resolveProject(this.svc, link.organizationId, projectId);
    if (!project) throw new LinkFailure("invalid_request", "The project was not found.");
    return project;
  }

  private async start(caller: Caller, threadId: string, payload: Input) {
    const { projectId, modelSelection } = payload;
    const project = await this.ownProject(caller.link, String(projectId ?? ""));
    const refusal = await this.gateway.providerRefusal(project.environmentId, { modelSelection });
    if (refusal) throw new LinkFailure("provider_unavailable", refusal);
    return this.gateway.begin(caller.link, threadId, payload, caller.link.connectionId).catch((error) => {
      throw new LinkFailure("orchestration_error", errorText(error));
    });
  }

  private async currentRun(caller: Caller, threadId: string) {
    const { thread, recentRuns } = parsed<{
      thread: { projectId: string; providerInstanceId: string; model: string };
      recentRuns: { runId: string; status: string }[];
    }>(await this.sandboxes.call(threadId, "t3_thread_read", { threadId, limit: 1, runLimit: 1 }, this.headersFor(caller)));
    return { thread, run: recentRuns.at(-1) ?? null };
  }

  private async send(caller: Caller, threadId: string, input: Input) {
    const { runId, status } = parsed<{ runId: string; status: string }>(
      await this.sandboxes.call(threadId, "t3_thread_send", {
        threadId,
        message: input.message,
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        clientRequestId: `launch:${threadId}`,
      }, this.headersFor(caller)),
    );
    return { runId, status };
  }

  launch(caller: Caller, input: Input) {
    return this.fleet.launching(this.launchOnce(caller, input));
  }

  private async launchOnce(caller: Caller, input: Input) {
    refuseUnsupported(input, {
      attachments: "A thread in t3cloud can't start with attachments over a link yet.",
      reviewPullRequest: "t3cloud doesn't start dedicated review threads over a link. Launch a thread and ask for the review in its message.",
    });
    const strategy = record(input.workspaceStrategy) ?? { type: "root" };
    if (strategy.type === "existing_worktree") throw new LinkFailure("invalid_request", "Every t3cloud thread gets its own checkout. Omit workspaceStrategy.");
    if (hasContent(input.outputSchema) && !text(input.message)) throw new LinkFailure("invalid_request", "outputSchema needs a message.");
    const title = text(input.title);
    if (!title) throw new LinkFailure("invalid_request", "A thread needs a title.");
    const { link } = caller;
    const modes = modesWithin(caller.limits, input);
    const projectId = input.scratch === true ? await this.scratchProject(link) : text(input.projectId);
    if (!projectId) throw new LinkFailure("invalid_request", "Pass a projectId from t3_project_list.");
    const threadId = this.requestedThreadId(link, input.clientRequestId);
    return this.queue.run(threadId, async () => {
      const address = `<${threadAddress(this.sandboxes.ownEnvironmentId, threadId)}>`;
      if (await this.gateway.ownThread(link, threadId)) {
        const { thread, run } = await this.currentRun(caller, threadId);
        const started = run ?? (text(input.message) ? await this.send(caller, threadId, input) : null);
        return {
          threadId, link: address, projectId: thread.projectId,
          modelSelection: { instanceId: thread.providerInstanceId, model: thread.model },
          runId: started?.runId ?? null, status: started?.status ?? null,
        };
      }
      const { environmentId } = await this.ownProject(link, projectId);
      const modelSelection = record(input.modelSelection) ?? defaultModel(await this.catalog(link, environmentId));
      const branch = text(strategy.branch);
      const baseRef = strategy.type === "root" ? branch : text(strategy.baseRef);
      const payload = {
        commandId: crypto.randomUUID(), projectId, title, modelSelection, ...modes,
        workspaceStrategy: { type: "root", ...(branch ? { branch } : {}) },
      };
      const started = await this.start(caller, threadId, payload);
      try {
        if (baseRef || branch) await checkOutBase(this.fleet, threadId, started.worktreePath, baseRef, branch);
        await this.fleet.launchThread(started, threadId, payload);
        await this.fleet.whenListed(threadId);
        const run = text(input.message) ? await this.send(caller, threadId, input) : null;
        return { threadId, link: address, projectId, modelSelection, runId: run?.runId ?? null, status: run?.status ?? null };
      } catch (error) {
        await this.fleet.deleteThread(threadId).catch(() => undefined);
        throw error;
      }
    });
  }

  private async scratchProject(link: LinkSession) {
    const project = await defaultProject(this.svc, link.organizationId);
    if (!project) throw new LinkFailure("invalid_request", "t3cloud has no default environment to run this in. Pass a projectId from t3_project_list.");
    return project.id;
  }

  async import(caller: Caller, input: Input) {
    const source = record(input.source);
    const [from, thread, handoffId] = [text(source?.environmentId), text(source?.threadId), text(source?.handoffId)];
    if (!from || !thread || !handoffId) throw new LinkFailure("invalid_request", "A move names where the thread comes from.");
    const threadId = `thread:import:${digest(from, thread, handoffId)}`;
    return this.fleet.launching(this.queue.run(threadId, () => this.importOnce(caller, threadId, handoffId, input)));
  }

  private async importOnce(caller: Caller, threadId: string, handoffId: string, input: Input) {
    const { link } = caller;
    const own = await this.gateway.ownThread(link, threadId);
    if (own) {
      if (own.linkId !== link.connectionId) throw new LinkFailure("orchestration_error", "This handoff was already imported over another link.");
      if (await this.landed(caller, threadId)) return { threadId, projectId: own.projectId, created: false, runId: null };
      await this.fleet.deleteThread(threadId);
    }
    try {
      const moved = await this.importNew(caller, threadId, handoffId, input);
      await this.fleet.whenListed(threadId);
      return moved;
    } catch (error) {
      if (await this.gateway.ownThread(link, threadId)) await this.fleet.deleteThread(threadId);
      throw new LinkFailure("thread_not_found", errorText(error));
    }
  }

  private async landed(caller: Caller, threadId: string) {
    try {
      await this.currentRun(caller, threadId);
      return true;
    } catch (error) {
      if (error instanceof LinkFailure && error.code === "thread_not_found") return false;
      throw new LinkFailure("orchestration_error", errorText(error));
    }
  }

  private async importNew(caller: Caller, threadId: string, handoffId: string, input: Input) {
    refuseUnsupported(input, {
      scratch: "A thread without a project can't move to t3cloud. Give it a project with a repository first.",
      worktreePath: "A thread that moves to t3cloud gets its own checkout; omit worktreePath.",
    });
    const { link } = caller;
    const { bundle: sent, subagentBranches, scratch: _scratch, ...moved } = input;
    const bundle = record(sent);
    if (hasContent(subagentBranches) && !bundle) throw new LinkFailure("invalid_request", "Subagent branches require a Git bundle.");
    modesWithin(caller.limits, input);
    const attachmentId = String(bundle?.attachmentId ?? "");
    const branch = bundle ? text(bundle.branch) : text(input.branch);
    const checkout = async () => (await this.start(caller, threadId, input)).worktreePath;
    const worktreePath = bundle ? await this.uploads.hold(link, attachmentId, async () => {
      const path = await checkout();
      const work: HandedOffWork = {
        handoffId, branch, tip: String(bundle.tip), snapshot: String(bundle.snapshot),
        subagentBranches: (Array.isArray(subagentBranches) ? subagentBranches : []) as HandedOffWork["subagentBranches"],
      };
      await applyHandedOffWork(this.fleet, threadId, path, await this.uploads.read(link, attachmentId), work)
        .finally(() => this.uploads.discard(link, attachmentId));
      return path;
    }) : await checkout();
    try {
      return parsed<Input>(await this.sandboxes.call(threadId, "t3_thread_import", { ...moved, worktreePath, ...(branch ? { branch } : {}) }, this.headersFor(caller)));
    } catch (error) {
      if (!(error instanceof LinkFailure) && (await this.landed(caller, threadId).catch(() => false)))
        return { threadId, projectId: input.projectId, created: true, runId: null };
      throw error;
    }
  }
}
