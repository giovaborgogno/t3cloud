import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { and, desc, eq } from "drizzle-orm";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { SourceControlRepositoryError } from "@t3tools/contracts/sourceControl";
import { errorText } from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import { isMember } from "../auth/actor.ts";
import type { Approvals } from "../core/approvals.ts";
import { repositoryFailure, type ProjectClones, type StartInput } from "../core/clones.ts";
import type { SavedConversation } from "../core/conversations.ts";
import { threadIdFromPath, threadWorkspace, type Fleet, type ProviderStatus } from "../core/fleet.ts";
import { AssetAttachmentNotFoundError, type AssetResource } from "@t3tools/contracts/assets";
import { assetThread, isPendingAttachment, wrapAssetUrl } from "./assets.ts";
import { Attachments, type AnnouncedFile } from "./attachments.ts";
import { defaultProject, projectIdFromPath, projectsOf, resolveProject } from "../core/projects.ts";
import { ScheduledTasks } from "../core/schedules.ts";
import type { Owner, Services } from "../core/services.ts";
import type { ShellItem } from "../core/shell.ts";
import { purpose } from "../vault/vault.ts";
import { T3_AUTH } from "./http.ts";
import { McpServers, toSignInError } from "./mcp.ts";
import { forT3Cloud, providerCatalog } from "./providers.ts";
import { t3cloudOwned } from "../core/t3settings.ts";
import { fromJson, toJson } from "../core/t3codec.ts";
import inventory from "./inventory.json" with { type: "json" };
import { descriptor } from "./descriptor.ts";
import type { Forge } from "./forge.ts";

export interface MethodPolicy {
  readonly key: "thread" | "project" | "path" | "global";
  readonly stream: boolean;
  readonly policy: "thread" | "path" | "native" | "static" | "deny";
  readonly answer?: unknown;
  readonly items?: readonly unknown[];
  readonly open?: boolean;
  readonly beforeThread?: boolean;
  readonly passive?: boolean;
  readonly whileAsleep?: "wait" | "saved" | "remembered" | { readonly answer: unknown };
}

export const METHODS = inventory as Record<string, MethodPolicy>;

export interface GatewaySession {
  readonly userId: string;
  readonly organizationId: string;
  readonly connectionId: string;
}

const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;

function denied(message: string) {
  return new EnvironmentAuthorizationError({ message, requiredScope: "orchestration:operate" });
}

const NOT_A_REPO = {
  isRepo: false,
  hasPrimaryRemote: false,
  isDefaultRef: false,
  refName: null,
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
};

function beforeThreadAnswer(method: string, payload: Record<string, unknown>) {
  switch (method) {
    case "subscribeVcsStatus":
      return { items: [{ _tag: "snapshot", local: NOT_A_REPO, remote: null }], open: true };
    case "subscribeVcsBranch":
      return { items: [{ refName: null }], open: true };
    case "vcs.refreshBranch":
      return { answer: null };
    case "vcs.refreshStatus":
      return {
        answer: { ...NOT_A_REPO, hasUpstream: false, aheadCount: 0, behindCount: 0, pr: null },
      };
    case "vcs.listRefs":
      return {
        answer: { refs: [], isRepo: false, hasPrimaryRemote: false, nextCursor: null, totalCount: 0 },
      };
    case "projects.searchEntries":
    case "projects.listEntries":
      return { answer: { entries: [], truncated: false } };
    case "projects.readFile":
      return {
        answer: {
          relativePath: String(payload.relativePath ?? "README.md"),
          contents: "",
          byteLength: 0,
          truncated: false,
        },
      };
    case "filesystem.browse":
      return { answer: { parentPath: "/t3cloud/p", entries: [] } };
    case "review.getDiffPreview":
      return { answer: { cwd: String(payload.cwd ?? "/"), generatedAt: new Date().toISOString(), sources: [] } };
    default:
      return null;
  }
}

function pathOf(payload: Record<string, unknown>) {
  for (const field of ["cwd", "worktreePath", "workspaceRoot", "path"]) {
    const value = payload[field];
    if (typeof value === "string") return value;
  }
  return null;
}

export function safePath(path: string) {
  return path.startsWith("/") && !path.split("/").some((part) => part === ".." || part === ".") && !path.includes("\0");
}

export function modelProviders(value: unknown, found: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 12 || value === null || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    for (const item of value) modelProviders(item, found, depth + 1);
    return found;
  }
  for (const [key, item] of Object.entries(value)) {
    if (key === "modelSelection" && item && typeof item === "object" && "instanceId" in item)
      found.add(String((item as { instanceId: unknown }).instanceId));
    else modelProviders(item, found, depth + 1);
  }
  return found;
}

const FROM_AN_AGENT = ["senderThreadId", "linkedSender", "answeredBy", "scheduledTaskId"];

function personReply(command: Record<string, unknown>) {
  const { type, createdBy = "user", requestId = null, decision, answers, text } = command;
  if (createdBy !== "user" || FROM_AN_AGENT.some((field) => command[field] !== undefined)) return null;
  if (type === "message.dispatch") return { requestId: null, decision: null, text: String(text) };
  if (type !== "runtime-request.respond") return null;
  return { requestId, decision: typeof decision === "string" ? decision : null, text: Object.values(answers ?? {}).flat().join(" ") };
}

const ORDERED_PREFIXES = ["terminal.", "orchestration.dispatchCommand"];

function awakeOrGone(fleet: Fleet, threadId: string) {
  return Effect.callback<boolean>((resume) => {
    const stop = fleet.whenAwakeOrGone(threadId, (awake) => resume(Effect.succeed(awake)));
    return Effect.sync(stop);
  });
}

const MAX_REMEMBERED_PER_THREAD = 32;
const MAX_REMEMBERED_PATH = 1024;
const MEMBERSHIP_TTL_MS = 15_000;

type ThreadOwnership = {
  organizationId: string; ownerUserId: string; environmentId: string; projectId: string; linkId: string | null; root: string | null;
};

const OWNERSHIP = {
  organizationId: schema.thread.organizationId,
  ownerUserId: schema.thread.ownerUserId,
  environmentId: schema.thread.environmentId,
  projectId: schema.thread.projectId,
  linkId: schema.thread.linkId,
  root: schema.sandbox.root,
};

export function normalizedPath(path: string) {
  const collapsed = path.replace(/\/{2,}/g, "/");
  return collapsed.length > 1 ? collapsed.replace(/\/$/, "") : collapsed;
}

function keepsOrder(method: string) {
  return ORDERED_PREFIXES.some((prefix) => method.startsWith(prefix));
}

export class Gateway {
  private readonly lanes = new WeakMap<object, Map<string, Semaphore.Semaphore>>();
  private readonly lastSeen = new Map<string, Map<string, unknown>>();
  private readonly memberships = new WeakMap<object, { checked: number; ok: boolean }>();
  private readonly mcp: McpServers;
  readonly attachments: Attachments;
  readonly schedules: ScheduledTasks;
  private readonly owners = new Map<string, ThreadOwnership & { checked: number }>();

  private seenKey(session: GatewaySession, method: string, payload: Record<string, unknown>) {
    const path = normalizedPath(pathOf(payload) ?? "");
    if (path.length > MAX_REMEMBERED_PATH) return null;
    const shape = method === "review.getDiffPreview"
      ? JSON.stringify([payload.baseRef, payload.ignoreWhitespace, payload.sourceKind])
      : `${payload.omitResult === true ? "o" : ""}${payload.localOnly === true ? "l" : ""}`;
    return `${session.organizationId}\u0000${session.userId}\u0000${method}\u0000${shape}\u0000${path}`;
  }

  private remembered(session: GatewaySession, threadId: string, method: string, payload: Record<string, unknown>) {
    const key = this.seenKey(session, method, payload);
    return key === null ? undefined : this.lastSeen.get(threadId)?.get(key);
  }

  private remember(session: GatewaySession, threadId: string, method: string, payload: Record<string, unknown>, value: unknown) {
    const key = this.seenKey(session, method, payload);
    if (key === null) return;
    let byKey = this.lastSeen.get(threadId);
    if (!byKey) this.lastSeen.set(threadId, (byKey = new Map()));
    if (!byKey.has(key) && byKey.size >= MAX_REMEMBERED_PER_THREAD) return;
    byKey.set(key, value);
  }

  forgetThread(threadId: string) {
    this.lastSeen.delete(threadId);
    this.owners.delete(threadId);
  }

  rememberedCount() {
    let count = 0;
    for (const byKey of this.lastSeen.values()) count += byKey.size;
    return count;
  }

  private lane(session: GatewaySession, threadId: string) {
    let byThread = this.lanes.get(session);
    if (!byThread) this.lanes.set(session, (byThread = new Map()));
    let lane = byThread.get(threadId);
    if (!lane) byThread.set(threadId, (lane = Semaphore.makeUnsafe(1)));
    return lane;
  }

  private async stillMember(session: GatewaySession) {
    const cached = this.memberships.get(session);
    if (cached && Date.now() - cached.checked < MEMBERSHIP_TTL_MS) return cached.ok;
    const ok = await isMember(this.svc.db, session.organizationId, session.userId);
    this.memberships.set(session, { checked: Date.now(), ok });
    return ok;
  }

  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
    private readonly clones: ProjectClones,
    readonly forge: Forge,
    private readonly approvals: Approvals,
  ) {
    this.mcp = new McpServers(fleet);
    this.attachments = new Attachments(fleet);
    const unattended = (owner: Owner): GatewaySession => ({ ...owner, connectionId: "schedule" });
    this.schedules = new ScheduledTasks(svc, fleet, {
      launch: (owner, payload) => this.launch(unattended(owner), payload),
      dispatch: (owner, command) =>
        Effect.runPromise(this.handle(unattended(owner), "orchestration.dispatchCommand", command) as Effect.Effect<unknown, unknown>),
      refusal: (environmentId, payload) => this.providerRefusal(environmentId, payload),
    });
    fleet.onThreadGone((threadId) => {
      this.forgetThread(threadId);
      approvals.forget(threadId);
    });
  }

  private async allowedProviders(environmentId: string) {
    const [row] = await this.svc.db
      .select({ providers: schema.environment.providers })
      .from(schema.environment)
      .where(eq(schema.environment.id, environmentId));
    return new Set<string>(row?.providers.enabled ?? []);
  }

  async providerRefusal(environmentId: string, payload: unknown) {
    const asked = modelProviders(payload);
    if (!asked.size) return null;
    const allowed = await this.allowedProviders(environmentId);
    const refused = [...asked].filter((provider) => !allowed.has(provider));
    if (!refused.length) return null;
    return `t3cloud: this environment does not offer ${refused.join(", ")}. It offers ${[...allowed].join(", ") || "no providers"}; change that in the environment's settings.`;
  }

  private async threadOwnership(threadId: string) {
    const cached = this.owners.get(threadId);
    if (cached && Date.now() - cached.checked < MEMBERSHIP_TTL_MS) return cached;
    const [row] = await this.svc.db
      .select(OWNERSHIP)
      .from(schema.thread)
      .leftJoin(schema.sandbox, eq(schema.sandbox.threadId, schema.thread.id))
      .where(eq(schema.thread.id, threadId));
    if (!row) {
      this.owners.delete(threadId);
      return null;
    }
    if (row.root) {
      for (const [id, entry] of this.owners) if (Date.now() - entry.checked >= MEMBERSHIP_TTL_MS) this.owners.delete(id);
      this.owners.set(threadId, { ...row, checked: Date.now() });
    }
    return row;
  }

  async ownThread(session: GatewaySession, threadId: string) {
    const row = await this.threadOwnership(threadId);
    return row && row.organizationId === session.organizationId && row.ownerUserId === session.userId ? row : null;
  }

  async ownThreadInSandbox(session: GatewaySession, threadId: string) {
    const own = await this.ownThread(session, threadId);
    const starting = own && this.fleet.starting.untilInSandbox(threadId);
    if (!starting) return own;
    await starting;
    return this.ownThread(session, threadId);
  }

  async reachThread(session: GatewaySession, threadId: string) {
    const own = await this.ownThreadInSandbox(session, threadId);
    if (own) return { ...own, sandboxThreadId: threadId, isInner: false };
    if (await this.threadOwnership(threadId)) return null;
    const { innerThread, sandbox, thread } = schema;
    const [outer] = await this.svc.db
      .select({ ...OWNERSHIP, sandboxThreadId: thread.id })
      .from(innerThread)
      .innerJoin(thread, eq(thread.id, innerThread.sandboxThreadId))
      .leftJoin(sandbox, eq(sandbox.threadId, thread.id))
      .where(and(eq(innerThread.id, threadId), eq(thread.organizationId, session.organizationId), eq(thread.ownerUserId, session.userId)))
      .orderBy(desc(thread.lastActiveAt))
      .limit(1);
    return outer ? { ...outer, isInner: true } : null;
  }

  private configStream(session: GatewaySession) {
    const gateway = this;
    return Stream.unwrap(Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(gateway.fleet.shells.configuration);
      const snapshot = () => Effect.promise(async () => ({ version: 1, type: "snapshot", config: await gateway.config(session) }));
      const changes = Stream.fromSubscription(subscription).pipe(
        Stream.filter((event) => event.organizationId === session.organizationId && (!event.userId || event.userId === session.userId)),
        Stream.filterEffect(() => Effect.promise(() => gateway.stillMember(session))),
        Stream.mapEffect((event): Effect.Effect<unknown> => event.settings
          ? Effect.promise(async () => ({
              version: 1, type: "settingsUpdated",
              payload: { settings: await gateway.fleet.settings.forClient(session) },
            }))
          : event.userId
          ? Effect.promise(async () => ({
              version: 1, type: "providerStatuses",
              payload: { providers: await providerCatalog(gateway.svc, gateway.fleet, session) },
            }))
          : snapshot()),
      );
      return Stream.concat(Stream.fromEffect(snapshot()), changes);
    }));
  }

  async config(session: GatewaySession) {
    const [fallback, providers, settings] = await Promise.all([
      defaultProject(this.svc, session.organizationId),
      providerCatalog(this.svc, this.fleet, session),
      this.fleet.settings.forClient(session),
    ]);
    return {
      ...(fallback ? { scratchWorkspaceRoot: fallback.workspaceRoot } : {}),
      environment: descriptor(this.svc.config, settings.environmentName),
      auth: T3_AUTH,
      cwd: "/t3cloud",
      keybindingsConfigPath: "/t3cloud/keybindings.json",
      keybindings: [],
      issues: [],
      providers,
      availableEditors: [],
      observability: {
        logsDirectoryPath: "/t3cloud/logs",
        localTracingEnabled: false,
        otlpTracesEnabled: false,
        otlpMetricsEnabled: false,
      },
      settings,
    };
  }

  async shellSnapshot(session: GatewaySession, archived: boolean) {
    const snapshotSequence = this.fleet.shells.current(session.organizationId);
    const starting = archived ? [] : this.fleet.starting.shellsOf(session);
    const [projects, rows, cipher] = await Promise.all([
      archived ? [] : projectsOf(this.svc, session.organizationId),
      this.svc.db
        .select({ id: schema.thread.id, title: schema.thread.title, shell: schema.thread.shell })
        .from(schema.thread)
        .where(
          and(
            eq(schema.thread.organizationId, session.organizationId),
            eq(schema.thread.ownerUserId, session.userId),
            eq(schema.thread.archived, archived),
          ),
        ),
      this.svc.keys.cipher(session.organizationId),
    ]);
    const listed = rows.filter((row) => row.shell);
    const known = new Set(listed.map(({ id }) => id));
    const threads: Record<string, unknown>[] = listed
      .map((row) => ({
        ...(row.shell as Record<string, unknown>),
        id: row.id,
        title: row.title ? cipher.open(row.title, purpose.threadTitle(row.id)) : "New thread",
      }));
    return {
      schemaVersion: 2,
      snapshotSequence,
      projects,
      threads: archived ? [] : [...threads, ...starting.filter(({ id }) => !known.has(String(id)))],
      archivedThreads: archived ? threads : [],
    };
  }

  private shellStream(session: GatewaySession) {
    const owned = new Set<string>();
    return this.fleet.shells
      .subscribe(session.organizationId, async () => {
        const snapshot = await this.shellSnapshot(session, false);
        for (const thread of snapshot.threads) owned.add(String(thread.id));
        return { kind: "snapshot", snapshot } as unknown as ShellItem;
      })
      .pipe(
        Stream.filterEffect((item) =>
          Effect.promise(async () => {
            if (item.kind === "thread.updated") {
              const id = String((item.thread as { id: string }).id);
              if (owned.has(id)) return true;
              const own = await this.ownThread(session, id);
              if (own) owned.add(id);
              return Boolean(own);
            }
            if (item.kind === "thread.removed" || item.kind === "thread.patched") {
              const id = String(item.threadId);
              const mine = owned.has(id);
              if (item.kind === "thread.removed") owned.delete(id);
              return mine;
            }
            return true;
          }),
        ),
      );
  }

  private forward(
    session: GatewaySession,
    threadId: string,
    method: string,
    payload: Record<string, unknown>,
    stream: boolean,
    remember = false,
  ) {
    const fleet = this.fleet;
    const keep = (value: unknown) =>
      Effect.sync(() => {
        if (!remember) return;
        const event = value as { _tag?: string; local?: unknown; remote?: unknown };
        const previous = this.remembered(session, threadId, method, payload) as { _tag?: string } | undefined;
        const store = (next: unknown) => this.remember(session, threadId, method, payload, next);
        if (method !== "subscribeVcsStatus" || event._tag === "snapshot") store(value);
        else if (previous?._tag === "snapshot" && event._tag === "localUpdated") store({ ...previous, local: event.local });
        else if (previous?._tag === "snapshot" && event._tag === "remoteUpdated") store({ ...previous, remote: event.remote });
      });
    const upstream = Effect.tryPromise({ try: () => fleet.clientFor(threadId), catch: toDenied });
    if (!stream)
      return Effect.flatMap(upstream, (client) => Effect.tap(client[method]!(payload) as Effect.Effect<unknown, unknown>, keep));
    const attach = (): Stream.Stream<unknown, unknown> =>
      Stream.unwrap(
        Effect.map(
          upstream,
          (client) =>
            Stream.concat(
              (client[method]!(payload) as Stream.Stream<unknown, unknown>).pipe(
                Stream.tap((value) => Effect.andThen(Effect.sync(() => fleet.touch(threadId)), keep(value))),
                Stream.catchCause((cause) => (fleet.isAwake(threadId) ? Stream.failCause(cause) : Stream.empty)),
              ),
              Stream.unwrap(
                Effect.suspend(() =>
                  fleet.isAwake(threadId)
                    ? Effect.succeed(Stream.empty)
                    : awakeOrGone(fleet, threadId).pipe(Effect.map((awake) => (awake ? attach() : Stream.empty))),
                ),
              ),
            ),
        ),
      );
    return attach();
  }

  private async conversationAsleep(threadId: string, payload: Record<string, unknown>) {
    if (this.fleet.isAwake(threadId)) return null;
    const { conversations } = this.fleet;
    const takesRecent = payload.acceptBoundedSnapshot === true;
    const gone = await this.fleet.isGone(threadId);
    const complete = takesRecent && !gone ? null : await conversations.read(threadId, "complete");
    const saved = complete?.upToDate ? complete : await conversations.read(threadId, "recent");
    return saved?.snapshot.hasMoreHistory && !takesRecent && !gone ? null : saved;
  }

  private readAsleep(session: GatewaySession, threadId: string, payload: Record<string, unknown>, { eventLogId, snapshot }: SavedConversation) {
    const method = "orchestration.subscribeThread";
    const heldLog = typeof payload.eventLogId === "string" ? payload.eventLogId : eventLogId;
    const upToDate = typeof payload.afterSequence === "number" && payload.afterSequence >= snapshot.snapshotSequence && heldLog === eventLogId;
    const items = [
      ...(upToDate ? [] : [{ kind: "snapshot", ...snapshot }]),
      ...(payload.requestCompletionMarker === true ? [{ kind: "synchronized", ...(eventLogId !== null && { eventLogId }) }] : []),
    ];
    const resumed = {
      ...payload,
      afterSequence: upToDate ? payload.afterSequence : snapshot.snapshotSequence,
      ...(eventLogId !== null && { eventLogId }),
    };
    return Stream.concat(
      Stream.fromIterable(items).pipe(Stream.map((item) => fromJson(method, item))),
      this.onceAwake(session, threadId, method, resumed, false),
    );
  }

  private onceAwake(session: GatewaySession, threadId: string, method: string, payload: Record<string, unknown>, remember: boolean) {
    return Stream.unwrap(
      awakeOrGone(this.fleet, threadId).pipe(
        Effect.map((awake) =>
          awake ? (this.forward(session, threadId, method, payload, true, remember) as Stream.Stream<unknown, unknown>) : Stream.never,
        ),
      ),
    );
  }

  async threadBodyAsleep(threadId: string, route: string) {
    if (this.fleet.isAwake(threadId)) return null;
    const { conversations } = this.fleet;
    if (route === "/bounded") {
      const saved = await this.conversationAsleep(threadId, { acceptBoundedSnapshot: true });
      return saved && { ...saved.snapshot, ...(saved.eventLogId !== null && { eventLogId: saved.eventLogId }) };
    }
    if (route === "/history") return null;
    const saved = await conversations.read(threadId, "complete");
    if (!saved?.upToDate && !(saved && (await this.fleet.isGone(threadId)))) return null;
    const { snapshotSequence, projection } = saved.snapshot;
    if (route === "") return { snapshotSequence, projection };
    return { threadId, title: projection.thread.title, updatedAt: projection.updatedAt, items: projection.visibleTurnItems };
  }

  private static(
    tag: string,
    policy: { answer?: unknown; items?: readonly unknown[]; open?: boolean },
    stream: boolean,
  ) {
    if (!stream) return Effect.sync(() => fromJson(tag, policy.answer ?? null));
    const items = Stream.fromIterable(policy.items ?? []).pipe(Stream.map((item) => fromJson(tag, item)));
    return policy.open ? Stream.concat(items, Stream.never) : items;
  }

  private deny(stream: boolean, message: string) {
    return stream ? Stream.fail(denied(message)) : Effect.fail(denied(message));
  }

  async begin(session: GatewaySession, threadId: string, payload: Record<string, unknown>, linkId?: string) {
    if (!(await this.stillMember(session))) throw denied("t3cloud: you are no longer a member of this organization.");
    const projectId = String(payload.projectId ?? "");
    const project = await resolveProject(this.svc, session.organizationId, projectId);
    if (!project) throw denied("t3cloud: that project is not one of your environments.");
    const refusal = await this.providerRefusal(project.environmentId, payload);
    if (refusal) throw denied(refusal);
    const existing = await this.svc.db.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.id, threadId));
    if (existing.length) throw denied("t3cloud: that thread id is taken.");
    return this.fleet
      .startThread({
        organizationId: session.organizationId,
        userId: session.userId,
        environmentId: project.environmentId,
        projectId,
        threadId,
        linkId,
        launch: payload,
      })
      .catch((error) => {
        throw toDenied(error);
      });
  }

  private launch(session: GatewaySession, payload: Record<string, unknown>) {
    return this.fleet.launching(this.launchThread(session, payload));
  }

  private async launchThread(session: GatewaySession, payload: Record<string, unknown>) {
    const threadId = typeof payload.threadId === "string" ? payload.threadId : crypto.randomUUID();
    this.attachments.requireAll(session, payload);
    const started = await this.begin(session, threadId, payload);
    const delivered = await this.attachments.deliver(session, threadId, payload).catch(async (error) => {
      await this.fleet.deleteThread(threadId).catch(() => undefined);
      throw error;
    });
    return this.fleet.launchThread(started, threadId, delivered);
  }

  private native(session: GatewaySession, method: string, payload: Record<string, unknown>): unknown {
    if (method === "orchestration.launchThread") return this.nativeJson(session, method, payload);
    const stream = METHODS[method]?.stream ?? false;
    const gate = Effect.promise(() => this.stillMember(session));
    const answer = (ok: boolean) =>
      ok ? this.nativeAnswer(session, method, payload) : this.deny(stream, "t3cloud: you are no longer a member of this organization.");
    if (stream) return Stream.unwrap(Effect.map(gate, (ok) => answer(ok) as Stream.Stream<unknown, unknown>));
    return Effect.flatMap(gate, (ok) => answer(ok) as Effect.Effect<unknown, unknown>);
  }

  private nativeAnswer(session: GatewaySession, method: string, payload: Record<string, unknown>): unknown {
    const answer = this.nativeJson(session, method, payload);
    if (Effect.isEffect(answer)) return Effect.map(answer as Effect.Effect<unknown, unknown>, (value) => fromJson(method, value));
    return (answer as Stream.Stream<unknown, unknown>).pipe(Stream.map((item) => fromJson(method, item)));
  }

  private nativeJson(session: GatewaySession, method: string, payload: Record<string, unknown>): unknown {
    switch (method) {
      case "server.getConfig":
        return Effect.promise(() => this.config(session));
      case "subscribeServerConfig":
        return this.configStream(session);
      case "subscribeServerLifecycle": {
        const started = Effect.promise(async () => {
          const { environmentName } = await this.fleet.settings.read(session);
          const environment = descriptor(this.svc.config, environmentName);
          return Stream.fromIterable([
            { version: 1, sequence: 0, type: "welcome", payload: { environment, cwd: "/t3cloud", projectName: "t3cloud" } },
            { version: 1, sequence: 1, type: "ready", payload: { at: new Date().toISOString(), environment } },
          ]);
        });
        return Stream.concat(Stream.unwrap(started), Stream.never);
      }
      case "server.getSettings":
        return Effect.promise(() => this.fleet.settings.forClient(session));
      case "server.updateSettings": {
        const patch = (payload.patch ?? {}) as ServerSettingsPatch;
        if (payload.providerInstanceMutation !== undefined || t3cloudOwned(patch))
          return Effect.fail(denied(`t3cloud: agents and their accounts belong to the environment. Change them at ${this.svc.config.publicUrl}.`));
        return Effect.tryPromise({ try: () => this.fleet.updateSettings(session, patch), catch: toDenied });
      }
      case "projectClone.start":
        return Effect.tryPromise({ try: () => this.clones.start(session, payload as StartInput), catch: toRepositoryFailure("cloneRepository") });
      case "projectClone.cancel":
        return Effect.promise(async () => ({ applied: await this.clones.cancel(session, String(payload.projectId)) }));
      case "projectClone.retry":
        return Effect.tryPromise({
          try: async () => ({ applied: await this.clones.retry(session, String(payload.projectId)) }),
          catch: toRepositoryFailure("cloneRepository"),
        });
      case "subscribeProjectClones":
        return this.clones.subscribe(session);
      case "sourceControl.lookupRepository":
        return Effect.tryPromise({
          try: () => this.clones.lookup(session, String(payload.provider), String(payload.repository)),
          catch: toRepositoryFailure("lookupRepository"),
        });
      case "server.discoverSourceControl":
        return Effect.promise(() => this.sourceControl(session));
      case "mcpGateway.servers":
        return Effect.promise(() => this.mcp.list(session, payload.projectId as string | undefined));
      case "mcpGateway.signIn.start":
        return this.signIn(payload, (target) => this.mcp.start(session, target));
      case "mcpGateway.signIn.complete":
        return this.signIn(payload, (target) => this.mcp.complete(session, target));
      case "mcpGateway.signOut":
        return this.signIn(payload, (target) => this.mcp.signOut(session, target));
      case "server.refreshProviders":
        return Effect.gen({ self: this }, function* () {
          const cwd = typeof payload.cwd === "string" ? payload.cwd : undefined;
          if (cwd && !safePath(cwd)) return yield* Effect.fail(denied("t3cloud: invalid workspace path."));
          const projectId = cwd && projectIdFromPath(cwd);
          const project = projectId ? yield* Effect.promise(() => resolveProject(this.svc, session.organizationId, projectId)) : null;
          if (projectId && !project) return yield* Effect.fail(denied("t3cloud: that project is not yours."));
          const providers = yield* Effect.promise(() => providerCatalog(this.svc, this.fleet, session, project?.environmentId));
          if (project && payload.instanceId && !providers.some((p) => p.instanceId === payload.instanceId))
            return yield* Effect.fail(denied("t3cloud: this provider is disabled."));
          if (project && payload.instanceId)
            void this.fleet.prewarm({ organizationId: session.organizationId, userId: session.userId, environmentId: project.environmentId })
              .catch((error) => console.error("[t3cloud] could not prepare a sandbox ahead of its thread", error));
          return { providers };
        });
      case "server.getProviderRuntimeModeLimits":
        return Effect.succeed({ limits: [] });
      case "projects.ensureScratch":
        return Effect.tryPromise({ try: () => this.scratchProject(session), catch: toDenied });
      case "attachments.createUploadUrl":
        return Effect.tryPromise({ try: () => this.attachments.prepare(session, payload as unknown as AnnouncedFile), catch: toDenied });
      case "attachments.delete":
        return Effect.promise(() => this.attachments.discard(session, String(payload.attachmentId)));
      case "server.probe":
        return Effect.succeed({ serverTime: new Date().toISOString() });
      case "orchestration.subscribeShell":
        return this.shellStream(session);
      case "orchestration.getArchivedShellSnapshot":
        return Effect.promise(() => this.shellSnapshot(session, true));
      case "orchestration.getThreadTitles":
        return Effect.succeed({});
      case "orchestration.getThreadLinkMetadata":
        return Effect.succeed({});
      case "orchestration.getWorktreeThreadIds":
        return Effect.succeed({ threadIds: [] });
      case "orchestration.searchThreads":
        return Effect.succeed({ matches: [] });
      case "orchestration.launchThread":
        return Effect.tryPromise({
          try: () => this.launch(session, payload),
          catch: (error) =>
            error instanceof Error && !("_tag" in error) ? toDenied(error) : error,
        });
      default:
        return this.schedules.answer(session, method, payload) ?? this.forge.answer(session, method, payload) ?? Effect.fail(denied(`t3cloud does not answer ${method}.`));
    }
  }

  private async scratchProject(session: GatewaySession) {
    const project = await defaultProject(this.svc, session.organizationId);
    if (!project) throw denied(`t3cloud: a thread without a project runs in the default environment, and yours holds more than one repository or was deleted. Pick a project, or set a default at ${this.svc.config.publicUrl}.`);
    return { projectId: project.id };
  }

  private async sourceControl(session: GatewaySession) {
    const [status, readable] = await Promise.all([this.fleet.github.status(session).catch(() => null), this.fleet.github.tokenFor(session).then(Boolean, () => false)]);
    const none = { _tag: "None" };
    return {
      versionControlSystems: [],
      sourceControlProviders: [{
        kind: "github",
        label: "GitHub",
        status: "available",
        version: none,
        installHint: `Connect GitHub at ${this.svc.config.publicUrl}/credentials.`,
        detail: none,
        auth: {
          status: readable ? "authenticated" : "unauthenticated",
          account: status?.login ? { _tag: "Some", value: status.login } : none,
          host: { _tag: "Some", value: "github.com" },
          detail: none,
        },
      }],
    };
  }

  private signIn(payload: Record<string, unknown>, run: (target: { server: string; projectId?: string; callbackUrl: string }) => Promise<unknown>) {
    const server = String(payload.server);
    return Effect.tryPromise({
      try: () => run({ ...payload, server, callbackUrl: String(payload.callbackUrl ?? "") }),
      catch: toSignInError(server),
    });
  }

  private threadSignIn(session: GatewaySession, threadId: string, method: string, payload: Record<string, unknown>) {
    return Effect.gen({ self: this }, function* () {
      const member = yield* Effect.promise(() => this.stillMember(session));
      const own = member ? yield* Effect.promise(() => this.reachThread(session, threadId)) : null;
      if (!own) return yield* Effect.fail(denied("t3cloud: that thread is not yours."));
      const answer = yield* this.signIn(payload, ({ server, callbackUrl }) => method === "provider.mcpSignIn.start"
        ? this.mcp.startInThread(session, own.projectId, server)
        : this.mcp.completeInThread(session, own.projectId, server, callbackUrl));
      if (answer) return fromJson(method, answer);
      return yield* this.guardThread(session, threadId, method, payload, false) as Effect.Effect<unknown, unknown>;
    });
  }

  handle(session: GatewaySession, method: string, rawPayload: unknown): unknown {
    const policy = METHODS[method];
    if (!policy) return Effect.fail(denied(`t3cloud does not know ${method}.`));
    const stream = policy.stream;
    const payload = (rawPayload && typeof rawPayload === "object" ? rawPayload : {}) as Record<string, unknown>;
    if (JSON.stringify(rawPayload ?? null).length > MAX_PAYLOAD_BYTES) return this.deny(stream, "t3cloud: the request is too large.");
    if (policy.policy === "deny") return this.deny(stream, `t3cloud does not offer ${method}.`);
    if (method === "server.refreshProviders" && typeof payload.cwd === "string") {
      const threadId = threadIdFromPath(payload.cwd);
      if (threadId) {
        if (!safePath(payload.cwd)) return this.deny(false, "t3cloud: invalid workspace path.");
        return this.refreshThreadProviders(session, threadId, payload.cwd, payload);
      }
    }
    if (method === "sourceControl.lookupRepository" && payload.cwd === undefined) return this.native(session, method, payload);
    if (method === "assets.createUrl") return this.assetUrl(session, method, payload);
    switch (policy.policy) {
      case "static":
        return this.static(method, policy, stream);
      case "native":
        return this.native(session, method, payload);
      case "thread": {
        const threadId = payload.threadId;
        if (typeof threadId !== "string") return this.deny(stream, `t3cloud needs a thread for ${method}.`);
        if (method.startsWith("provider.mcpSignIn.")) return this.threadSignIn(session, threadId, method, payload);
        return this.guardThread(session, threadId, method, payload, stream, undefined, policy);
      }
      case "path": {
        const path = pathOf(payload);
        if (path === null || !safePath(path)) return this.pathless(method, payload, policy, stream);
        const threadId = threadIdFromPath(path);
        if (threadId) return this.guardThread(session, threadId, method, payload, stream, path, policy);
        return this.pathless(method, payload, policy, stream, path);
      }
    }
  }

  private refreshThreadProviders(session: GatewaySession, threadId: string, cwd: string, payload: Record<string, unknown>) {
    return Effect.gen({ self: this }, function* () {
      const own = yield* Effect.promise(() => this.ownThread(session, threadId));
      if (!own?.root) return yield* Effect.fail(denied("t3cloud: that thread is not yours."));
      const enabled = yield* Effect.promise(() => this.allowedProviders(own.environmentId));
      if (typeof payload.instanceId === "string" && !enabled.has(payload.instanceId))
        return yield* Effect.fail(denied("t3cloud: this provider is disabled."));
      if (payload.fresh !== true && !this.fleet.isAwake(threadId) && (yield* Effect.promise(() => this.stillMember(session))))
        return { providers: yield* Effect.promise(() => providerCatalog(this.svc, this.fleet, session, own.environmentId)) };
      const answer = yield* this.guardThread(session, threadId, "server.refreshProviders", payload, false, cwd) as Effect.Effect<{
        providers: readonly { instanceId: string }[];
      }, unknown>;
      const visible = { providers: answer.providers.filter((provider) => enabled.has(provider.instanceId)) };
      if (payload.fresh === true && !payload.workspaceSnapshotsOnDemand)
        this.fleet.recordProviders(threadId, (toJson("server.refreshProviders", visible) as { providers: ProviderStatus[] }).providers);
      return { providers: visible.providers.map((provider) => forT3Cloud(this.svc.config, provider)) };
    });
  }

  private heldAssetUrl(session: GatewaySession, resource: AssetResource & { _tag: "attachment" }) {
    return Effect.flatMap(Effect.promise(() => this.stillMember(session)), (member) => {
      if (!member) return this.deny(false, "t3cloud: you are no longer a member of this organization.") as Effect.Effect<never, unknown>;
      const url = this.attachments.assetUrl(session, resource.attachmentId);
      return url ? Effect.succeed(url) : Effect.fail(new AssetAttachmentNotFoundError({ resource }));
    });
  }

  private assetUrl(session: GatewaySession, method: string, payload: Record<string, unknown>) {
    const resource = payload.resource as AssetResource;
    if (resource._tag === "attachment" && isPendingAttachment(resource.attachmentId)) return this.heldAssetUrl(session, resource);
    const target = assetThread(payload.resource);
    if (!target) return this.deny(false, "t3cloud does not serve that kind of asset.");
    let threadId: string | null;
    let path: string | undefined;
    if ("threadId" in target) threadId = target.threadId;
    else {
      if (!safePath(target.cwd)) return this.deny(false, "t3cloud needs a thread for that asset.");
      threadId = threadIdFromPath(target.cwd);
      path = target.cwd;
    }
    if (!threadId) return this.deny(false, "t3cloud needs a thread for that asset.");
    const key = this.svc.config.masterKey ?? "";
    const holder = threadId;
    return (this.guardThread(session, holder, method, payload, false, path) as Effect.Effect<unknown, unknown>).pipe(
      Effect.zip(Effect.promise(() => this.reachThread(session, holder))),
      Effect.flatMap(([result, own]) => {
        const value = result as { relativeUrl?: unknown };
        const wrapped = own && typeof value?.relativeUrl === "string" ? wrapAssetUrl(key, own.sandboxThreadId, value.relativeUrl) : null;
        return wrapped ? Effect.succeed({ ...value, relativeUrl: wrapped }) : Effect.fail(denied("t3cloud could not serve that asset."));
      }),
    );
  }

  private pathless(
    method: string,
    payload: Record<string, unknown>,
    policy: MethodPolicy,
    stream: boolean,
    path?: string,
  ) {
    if (!policy.beforeThread) return this.deny(stream, `t3cloud needs a thread for ${method}.`);
    if (path !== undefined && path !== "/t3cloud" && projectIdFromPath(path) === null)
      return this.deny(stream, `t3cloud needs a thread for ${method}.`);
    const answer = beforeThreadAnswer(method, payload);
    return answer ? this.static(method, answer, stream) : this.deny(stream, `t3cloud needs a thread for ${method}.`);
  }

  private async hearPerson(sandboxThreadId: string, threadId: string, command: Record<string, unknown>) {
    const reply = personReply(command);
    if (!reply) return;
    try {
      const client = await this.fleet.clientFor(sandboxThreadId);
      const { messages, turnItems } = (await Effect.runPromise(
        client["orchestration.getThreadProjection"]!({ threadId }) as Effect.Effect<unknown, unknown>,
      )) as OrchestrationV2ThreadProjection;
      const request = turnItems.find((item) => "requestId" in item && item.requestId === reply.requestId);
      if (request?.type === "approval_request") {
        if (reply.decision && request.prompt) this.approvals.answerCard(sandboxThreadId, request.prompt, reply.decision.startsWith("accept"));
        return;
      }
      const sinceLastMessage = messages.slice(messages.findLastIndex(({ role }) => role === "user") + 1).map(({ text }) => text);
      const questions = request?.type === "user_input_request" ? request.questions.map(({ question }) => question) : [];
      this.approvals.personWrote(sandboxThreadId, [...sinceLastMessage, ...questions].join("\n"), reply.text);
    } catch (error) {
      console.error("[t3cloud] could not read what the person answered", errorText(error));
    }
  }

  private async visitAsleep(threadId: string, visitedAt: string) {
    await this.fleet.visitAsleep(threadId, visitedAt);
    return { sequence: (await this.fleet.conversations.sequenceOf(threadId)) ?? 0 };
  }

  private guardThread(
    session: GatewaySession,
    threadId: string,
    method: string,
    payload: Record<string, unknown>,
    stream: boolean,
    path?: string,
    { passive, whileAsleep }: Pick<MethodPolicy, "passive" | "whileAsleep"> = {},
  ) {
    const check = Effect.promise(async () => {
      if (!(await this.stillMember(session))) return { own: null, refusal: null };
      const own = await this.reachThread(session, threadId);
      return { own, refusal: own ? await this.providerRefusal(own.environmentId, payload) : null };
    }).pipe(
      Effect.flatMap(({ own, refusal }) => {
        if (!own) return Effect.fail(denied("t3cloud: that thread is not yours."));
        if (refusal) return Effect.fail(denied(refusal));
        if (path !== undefined) {
          if (!own.root) return Effect.fail(denied("t3cloud: that thread has no sandbox."));
          const workspace = threadWorkspace(own.root, threadId);
          if (path !== workspace && !path.startsWith(`${workspace}/`))
            return Effect.fail(denied("t3cloud: that path is outside the thread's workspace."));
        }
        const { sandboxThreadId, isInner } = own;
        const decided = (decision: "done" | "forward" | "passive" | "asleep") => Effect.succeed({ decision, sandboxThreadId });
        if (method === "vcs.removeWorktree" && path !== undefined) return decided("done");
        if (this.fleet.isAwake(sandboxThreadId)) return decided("forward");
        if (passive) return decided("passive");
        return decided(whileAsleep === undefined || (isInner && whileAsleep === "saved") ? "forward" : "asleep");
      }),
    );
    const withSaved = Effect.flatMap(check, (checked) =>
      Effect.promise(async () => ({
        ...checked,
        saved: checked.decision === "asleep" && whileAsleep === "saved" ? await this.conversationAsleep(threadId, payload) : null,
      })),
    );
    if (stream)
      return Stream.unwrap(
        Effect.map(withSaved, ({ decision, sandboxThreadId, saved }) => {
          if (saved) return this.readAsleep(session, threadId, payload, saved);
          if (decision === "asleep" && whileAsleep === "wait") return this.onceAwake(session, sandboxThreadId, method, payload, false);
          if (decision === "passive") {
            const seen = this.remembered(session, threadId, method, payload);
            const later = this.onceAwake(session, threadId, method, payload, true);
            return seen === undefined ? later : Stream.concat(Stream.make(seen), later);
          }
          return this.forward(session, sandboxThreadId, method, payload, true, Boolean(passive)) as Stream.Stream<unknown, unknown>;
        }),
      );
    const remember = Boolean(passive) || (whileAsleep === "remembered" && payload.metadataOnly === true);
    const call = Effect.flatMap(check, ({ decision, sandboxThreadId }) => {
      if (decision === "done") return Effect.succeed(null);
      if (decision === "passive") {
        const seen = this.remembered(session, threadId, method, payload);
        if (seen !== undefined) return Effect.succeed(seen);
        const answer = beforeThreadAnswer(method, payload);
        return Effect.sync(() => fromJson(method, answer && "answer" in answer ? answer.answer : null));
      }
      const onward = () => this.forward(session, sandboxThreadId, method, payload, false, remember) as Effect.Effect<unknown, unknown>;
      if (decision === "asleep") {
        if (typeof whileAsleep === "object") return Effect.sync(() => fromJson(method, whileAsleep.answer));
        if (whileAsleep === "remembered") {
          const seen = remember ? this.remembered(session, threadId, method, payload) : undefined;
          return seen === undefined ? onward() : Effect.succeed(seen);
        }
        return Effect.flatMap(Effect.promise(() => this.conversationAsleep(threadId, {})), (saved) =>
          saved ? Effect.sync(() => fromJson(method, saved.snapshot.projection)) : onward(),
        );
      }
      if (method !== "orchestration.dispatchCommand") return onward();
      if (payload.type === "thread.visit" && typeof payload.visitedAt === "string" && !this.fleet.isAwake(sandboxThreadId))
        return Effect.promise(() => this.visitAsleep(threadId, payload.visitedAt as string));
      const forward = Effect.tryPromise({ try: () => this.attachments.deliver(session, sandboxThreadId, payload), catch: toDenied }).pipe(
        Effect.flatMap((delivered) => this.forward(session, sandboxThreadId, method, delivered, false) as Effect.Effect<unknown, unknown>),
      );
      return this.approvals.waits(sandboxThreadId)
        ? Effect.andThen(Effect.promise(() => this.hearPerson(sandboxThreadId, threadId, payload)), forward)
        : forward;
    });
    return keepsOrder(method) ? this.lane(session, threadId).withPermits(1)(call) : call;
  }
}

function toRepositoryFailure(operation: string) {
  return (error: unknown) => (error instanceof SourceControlRepositoryError ? error : repositoryFailure(operation, errorText(error)));
}

function toDenied(error: unknown) {
  if (error instanceof EnvironmentAuthorizationError) return error;
  return denied(`t3cloud: ${errorText(error)}`);
}

