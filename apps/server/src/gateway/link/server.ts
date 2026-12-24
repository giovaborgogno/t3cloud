import { errorText, T3CloudError } from "@t3cloud/contract";
import type { Fleet } from "../../core/fleet.ts";
import type { Services } from "../../core/services.ts";
import { linkSession, type LinkSession } from "../connections.ts";
import { environmentId } from "../descriptor.ts";
import type { Gateway } from "../rpc.ts";
import { LinkFailure } from "./failure.ts";
import { keptAlive } from "./kept-alive.ts";
import { limitsOf } from "./limits.ts";
import { LinkOAuth } from "./oauth.ts";
import { PROTOCOL_VERSION, threadAddress } from "./protocol.ts";
import { SandboxMcp } from "./sandbox-mcp.ts";
import { LinkThreads, type Caller } from "./threads.ts";
import { LinkUploads, UPLOAD_PREFIX } from "./uploads.ts";

const FORWARDED_HEADERS = ["t3-sender-thread", "t3-question-cursor", "t3-link-label"];
const DEFAULT_PAGE = 20;
const MAX_PAGE = 100;

type Input = Record<string, unknown>;
type Tool = {
  readonly description: string;
  readonly writes: boolean | ((input: Input) => boolean);
} & (
  | { readonly runs: "here"; readonly answer: (caller: Caller, input: Input) => Promise<unknown> }
  | { readonly runs: "in the thread's sandbox" }
);

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

const positive = (value: unknown, fallback: number) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : fallback);

function page<Item>(items: readonly Item[], input: Input) {
  const cursor = positive(input.cursor, 0);
  const limit = Math.min(Math.max(1, positive(input.limit, DEFAULT_PAGE)), MAX_PAGE);
  const shown = items.slice(cursor, cursor + limit);
  return { shown, nextCursor: cursor + shown.length < items.length ? cursor + shown.length : null };
}

export class LinkServer {
  private readonly oauth: LinkOAuth;
  private readonly uploads = new LinkUploads();
  private readonly sandboxes: SandboxMcp;
  private readonly threads: LinkThreads;
  private readonly environmentId: string;
  readonly tools: Readonly<Record<string, Tool>>;

  constructor(
    private readonly svc: Services,
    fleet: Fleet,
    private readonly gateway: Gateway,
    onRevoked: (connectionId: string) => void,
  ) {
    this.environmentId = environmentId(svc.config);
    this.oauth = new LinkOAuth(svc, onRevoked);
    this.sandboxes = new SandboxMcp(fleet, this.environmentId);
    this.threads = new LinkThreads(svc, fleet, gateway, this.sandboxes, this.uploads);
    const inSandbox = (description: string, writes: Tool["writes"]): Tool => ({ description, writes, runs: "in the thread's sandbox" });
    const here = (description: string, writes: boolean, answer: (caller: Caller, input: Input) => Promise<unknown>): Tool =>
      ({ description, writes, runs: "here", answer });
    this.tools = {
      orchestrator_capabilities: here("The agents and models your cloud environments offer.", false, (caller, input) => this.threads.capabilities(caller, input)),
      t3_project_list: here("List your cloud environments' projects.", false, (caller, input) => this.listProjects(caller, input)),
      t3_project_read: here("Read one project.", false, ({ link }, input) => this.threads.project(link, input.projectId)),
      t3_thread_list: here("List your cloud threads.", false, (caller, input) => this.listThreads(caller, input)),
      t3_thread_launch: here("Start a cloud thread in its own sandbox.", true, (caller, input) => this.threads.launch(caller, input)),
      t3_thread_import: here("Continue a thread that moves here from another T3 Code environment.", true, (caller, input) => this.threads.import(caller, input)),
      t3_attachment_prepare_upload: here("Get an upload URL for the Git work of a thread that moves here.", true, ({ link }, input) => this.uploads.prepare(link, input.upload)),
      t3_attachment_discard: here("Discard a pending upload.", true, async ({ link }, input) => {
        await this.uploads.discard(link, String(input.attachmentId ?? ""));
        return {};
      }),
      t3_thread_read: inSandbox("Read a cloud thread.", false),
      t3_thread_wait: inSandbox("Wait for a cloud thread's run.", false),
      t3_thread_send: inSandbox("Send a message to a cloud thread.", true),
      t3_thread_interrupt: inSandbox("Stop a cloud thread's run.", true),
      t3_thread_organize: inSandbox("Pin, snooze, settle or archive a cloud thread.", true),
      t3_thread_update: inSandbox("Rename a cloud thread.", true),
      t3_thread_configure: inSandbox("Read or change a cloud thread's model.", (input) => input.modelSelection !== undefined),
      t3_pending_request: inSandbox("Read or answer a cloud thread's pending questions.", (input) => input.action !== "list" && input.action !== "read"),
    };
  }

  forget(connectionId: string) {
    void this.uploads.forget(connectionId);
  }

  stop() {
    return this.uploads.stop();
  }

  async handle(request: Request, path: string) {
    if (path.startsWith(UPLOAD_PREFIX) && request.method === "POST") return this.uploads.receive(request, path.slice(UPLOAD_PREFIX.length));
    return this.oauth.handle(request, path);
  }

  private async listProjects({ link }: Caller, input: Input) {
    const { shown, nextCursor } = page(await this.threads.projects(link), input);
    return { projects: shown, nextCursor };
  }

  private async listThreads({ link }: Caller, input: Input) {
    const snapshot = await this.gateway.shellSnapshot(link, input.archived === true);
    const requested = input.clientRequestId === undefined ? null : this.threads.requestedThreadId(link, input.clientRequestId);
    const title = typeof input.titleContains === "string" ? input.titleContains.toLowerCase() : "";
    const statuses = Array.isArray(input.statuses) ? input.statuses : null;
    const now = new Date().toISOString();
    const listed = [...snapshot.threads, ...snapshot.archivedThreads]
      .map((shell) => describeThread(shell as Shell, this.environmentId, now))
      .filter((thread) =>
        (input.projectId === undefined || thread.projectId === input.projectId) &&
        (requested === null || thread.threadId === requested) &&
        thread.title.toLowerCase().includes(title) &&
        (statuses === null || statuses.includes(thread.status)) &&
        (typeof input.settled !== "boolean" || thread.settled === input.settled) &&
        (typeof input.snoozed !== "boolean" || thread.snoozed === input.snoozed))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const { shown, nextCursor } = page(listed, input);
    return { projectId: input.projectId ?? null, currentThreadId: null, threads: shown, nextCursor, total: listed.length };
  }

  private async inSandbox(caller: Caller, name: string, writes: boolean, input: Input) {
    const threadId = typeof input.threadId === "string" ? input.threadId : "";
    if (!threadId) throw new LinkFailure("invalid_request", "Pass the threadId of a cloud thread.");
    const { link } = caller;
    const own = await this.gateway.ownThread(link, threadId);
    if (!own) throw new LinkFailure("thread_not_found", `Thread ${threadId} is no longer available.`);
    if (writes && link.access !== "full-access" && own.linkId !== link.connectionId)
      throw new LinkFailure("capability_denied", "This link may only change threads that it started here. Link again with full access to change others.");
    const refusal = writes ? await this.gateway.providerRefusal(own.environmentId, input) : null;
    if (refusal) throw new LinkFailure("provider_unavailable", refusal);
    return this.sandboxes.call(threadId, name, input, this.threads.headersFor(caller));
  }

  private async run(caller: Caller, name: string, rawInput: Input) {
    const { environmentId: target, ...input } = rawInput;
    if (target !== undefined && target !== this.environmentId) throw new LinkFailure("capability_denied", "t3cloud doesn't reach other machines from a link.");
    const tool = Object.hasOwn(this.tools, name) ? this.tools[name] : undefined;
    if (!tool) throw new LinkFailure("capability_denied", `t3cloud does not offer ${name} over a link.`);
    const writes = typeof tool.writes === "function" ? tool.writes(input) : tool.writes;
    if (writes && caller.link.access === "read-only")
      throw new LinkFailure("capability_denied", "This tool changes the environment, and this link was approved for read-only access.");
    if (tool.runs === "here") return { text: JSON.stringify(await tool.answer(caller, input)), isError: false };
    return this.inSandbox(caller, name, writes, input);
  }

  private async answerCall(caller: Caller, name: string, input: Input) {
    try {
      return await this.run(caller, name, input);
    } catch (error) {
      const known = error instanceof LinkFailure;
      if (!known && !(error instanceof T3CloudError)) console.error("[t3cloud] a linked call failed", name, error);
      const failure = known ? { code: error.code, message: error.message } : { code: "orchestration_error", message: `t3cloud: ${errorText(error)}` };
      return { text: JSON.stringify(failure), isError: true };
    }
  }

  private async session(request: Request): Promise<LinkSession | null> {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    return token ? linkSession(this.svc, token) : null;
  }

  async call(request: Request): Promise<Response> {
    if (request.headers.has("origin")) return new Response(null, { status: 403 });
    const link = await this.session(request);
    if (!link)
      return reply({ error: "invalid_mcp_credential", message: "A valid T3 Code MCP credential is required." }, 401, { "www-authenticate": 'Bearer error="invalid_token"' });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const limits = limitsOf(link.access, request.headers.get("t3-mode-limit"));
    if (!limits) return reply({ error: "invalid_mode_limit", message: "T3-Mode-Limit must be <runtimeMode>/<interactionMode>, e.g. auto/default." }, 400);
    const message = (await request.json().catch(() => null)) as { id?: unknown; method?: unknown; params?: Input } | null;
    if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.method !== "string")
      return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one JSON-RPC message." } }, 400);
    const renewed = { "t3-link-expires-at": link.expiresAt.toISOString() };
    const { id, method, params = {} } = message;
    if (id === undefined) return new Response(null, { status: 202, headers: renewed });
    const result = (value: unknown, headers: Record<string, string> = {}) => reply({ jsonrpc: "2.0", id, result: value }, 200, { ...renewed, ...headers });
    switch (method) {
      case "initialize":
        return result(
          { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "t3cloud", version: this.svc.config.t3Version } },
          { "mcp-session-id": crypto.randomUUID() },
        );
      case "ping":
        return result({});
      case "tools/list":
        return result({
          tools: Object.entries(this.tools).map(([name, { description, writes }]) => ({
            name, description, inputSchema: { type: "object" }, annotations: { readOnlyHint: writes === false },
          })),
        });
      case "tools/call": {
        const caller: Caller = {
          link, limits,
          headers: Object.fromEntries(FORWARDED_HEADERS.flatMap((name) => {
            const value = request.headers.get(name);
            return value === null ? [] : [[name, value]];
          })),
        };
        const input = params.arguments && typeof params.arguments === "object" ? (params.arguments as Input) : {};
        const answered = this.answerCall(caller, String(params.name ?? ""), input).then(({ text, isError }) =>
          JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], ...(isError ? { isError } : {}) } }));
        return new Response(keptAlive(answered), { headers: { "content-type": "application/json", "cache-control": "no-store", ...renewed } });
      }
      default:
        return reply({ jsonrpc: "2.0", id, error: { code: -32601, message: `t3cloud does not answer ${method}.` } }, 200, renewed);
    }
  }
}

type Shell = Input & {
  id: string;
  title: string;
  projectId: string;
  status: string;
  modelSelection: { instanceId: string; model: string };
  lineage?: { parentThreadId?: string | null; relationshipToParent?: string | null };
  snoozedUntil?: string | null;
  settledAt?: string | null;
};

function describeThread(shell: Shell, environment: string, now: string) {
  const settled = shell.settledOverride === "settled";
  const snoozed = typeof shell.snoozedAt === "string" && (typeof shell.snoozedUntil !== "string" || shell.snoozedUntil > now);
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    link: `<${threadAddress(environment, shell.id)}>`,
    createdBy: shell.createdBy,
    creationSource: shell.creationSource,
    status: shell.status,
    latestRunId: shell.latestRunId ?? null,
    providerInstanceId: shell.modelSelection.instanceId,
    model: shell.modelSelection.model,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    linkedPullRequest: shell.linkedPullRequest ?? null,
    settled,
    settledAt: settled ? (shell.settledAt ?? null) : null,
    snoozed,
    snoozedUntil: snoozed ? (shell.snoozedUntil ?? null) : null,
    pinned: shell.pinnedAt != null,
    parentThreadId: shell.lineage?.parentThreadId ?? null,
    relationshipToParent: shell.lineage?.relationshipToParent ?? null,
    ...(shell.archivedAt == null ? {} : { archivedAt: shell.archivedAt }),
    itemCount: shell.visibleItemCount ?? 0,
    createdAt: shell.createdAt,
    updatedAt: shell.updatedAt,
  };
}
