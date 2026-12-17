import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { and, desc, eq, inArray } from "drizzle-orm";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { BerthError } from "@berth/contract";
import * as schema from "../db/schema.ts";
import { threadIdFromPath, threadRoot, type Fleet } from "../core/fleet.ts";
import { assetThread, wrapAssetUrl } from "./assets.ts";
import { defaultEnvironmentRoot, projectIdFromPath, projectsOf, resolveProject } from "../core/projects.ts";
import type { Services } from "../core/services.ts";
import type { ShellItem } from "../core/shell.ts";
import { fromJson } from "../core/t3codec.ts";
import inventory from "./inventory.json" with { type: "json" };
import { descriptor } from "./descriptor.ts";

export interface MethodPolicy {
  readonly key: "thread" | "project" | "path" | "global";
  readonly stream: boolean;
  readonly policy: "thread" | "path" | "native" | "static" | "deny";
  readonly answer?: unknown;
  readonly items?: readonly unknown[];
  readonly open?: boolean;
  readonly beforeThread?: boolean;
  readonly passive?: boolean;
}

export const METHODS = inventory as Record<string, MethodPolicy>;

export interface GatewaySession {
  readonly userId: string;
  readonly organizationId: string;
  readonly connectionId: string;
}

const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;

export function denied(message: string) {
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

export function normalizedPath(path: string) {
  const collapsed = path.replace(/\/{2,}/g, "/");
  return collapsed.length > 1 ? collapsed.replace(/\/$/, "") : collapsed;
}

export function keepsOrder(method: string) {
  return ORDERED_PREFIXES.some((prefix) => method.startsWith(prefix));
}

export class Gateway {
  private readonly lanes = new WeakMap<object, Map<string, Semaphore.Semaphore>>();
  private readonly lastSeen = new Map<string, Map<string, unknown>>();
  private readonly memberships = new WeakMap<object, { checked: number; ok: boolean }>();

  private seenKey(session: GatewaySession, method: string, payload: Record<string, unknown>) {
    const path = normalizedPath(pathOf(payload) ?? "");
    if (path.length > MAX_REMEMBERED_PATH) return null;
    return `${session.organizationId}\u0000${session.userId}\u0000${method}\u0000${path}`;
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
    const [row] = await this.svc.db
      .select({ id: schema.member.id })
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, session.organizationId), eq(schema.member.userId, session.userId)));
    const ok = Boolean(row);
    this.memberships.set(session, { checked: Date.now(), ok });
    return ok;
  }

  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
  ) {
    fleet.onThreadGone((threadId) => this.forgetThread(threadId));
  }

  private async allowedProviders(environmentId: string) {
    const [row] = await this.svc.db
      .select({ providers: schema.environment.providers })
      .from(schema.environment)
      .where(eq(schema.environment.id, environmentId));
    return new Set<string>(row?.providers.enabled ?? []);
  }

  private async providerRefusal(environmentId: string, payload: unknown) {
    const asked = modelProviders(payload);
    if (!asked.size) return null;
    const allowed = await this.allowedProviders(environmentId);
    const refused = [...asked].filter((provider) => !allowed.has(provider));
    if (!refused.length) return null;
    return `berth: this environment does not offer ${refused.join(", ")}. It offers ${[...allowed].join(", ") || "no providers"}; change that in the environment's settings.`;
  }

  async ownThread(session: GatewaySession, threadId: string) {
    const [row] = await this.svc.db
      .select({ thread: schema.thread, root: schema.sandbox.root, state: schema.sandbox.state })
      .from(schema.thread)
      .leftJoin(schema.sandbox, eq(schema.sandbox.threadId, schema.thread.id))
      .where(
        and(
          eq(schema.thread.id, threadId),
          eq(schema.thread.organizationId, session.organizationId),
          eq(schema.thread.ownerUserId, session.userId),
        ),
      );
    return row ?? null;
  }

  async providers(organizationId: string) {
    const builds = await this.svc.db
      .select({ manifest: schema.build.manifest, environmentId: schema.build.environmentId })
      .from(schema.build)
      .where(and(eq(schema.build.organizationId, organizationId), eq(schema.build.status, "ready")))
      .orderBy(desc(schema.build.number));
    const seen = new Map<string, unknown>();
    for (const build of builds) {
      const providers = (build.manifest as { providers?: Array<Record<string, unknown>> } | null)?.providers ?? [];
      for (const provider of providers) {
        const id = String(provider.instanceId);
        if (!seen.has(id)) seen.set(id, provider);
      }
    }
    if (seen.size) return [...seen.values()];
    return [
      {
        instanceId: "codex",
        driver: "codex",
        enabled: true,
        installed: true,
        version: null,
        status: "warning",
        message: "No environment has a ready build yet.",
        auth: { status: "unknown" },
        checkedAt: new Date().toISOString(),
        models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, isDefault: true }],
        slashCommands: [],
        skills: [],
      },
    ];
  }

  async config(session: GatewaySession) {
    const fallback = await defaultEnvironmentRoot(this.svc, session.organizationId);
    return {
      ...(fallback ? { scratchWorkspaceRoot: fallback } : {}),
      environment: descriptor(this.svc.config),
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
      cwd: "/berth",
      keybindingsConfigPath: "/berth/keybindings.json",
      keybindings: [],
      issues: [],
      providers: await this.providers(session.organizationId),
      availableEditors: [],
      observability: {
        logsDirectoryPath: "/berth/logs",
        localTracingEnabled: false,
        otlpTracesEnabled: false,
        otlpMetricsEnabled: false,
      },
      settings: {},
    };
  }

  async shellSnapshot(session: GatewaySession, archived: boolean) {
    const projects = await projectsOf(this.svc, session.organizationId);
    const rows = await this.svc.db
      .select()
      .from(schema.thread)
      .where(
        and(
          eq(schema.thread.organizationId, session.organizationId),
          eq(schema.thread.ownerUserId, session.userId),
          eq(schema.thread.archived, archived),
        ),
      );
    const cipher = await this.svc.keys.cipher(session.organizationId);
    const threads = rows
      .filter((row) => row.shell)
      .map((row) => ({
        ...(row.shell as Record<string, unknown>),
        id: row.id,
        title: row.title ? cipher.open(row.title, `thread-title:${row.id}`) : "New thread",
      }));
    return {
      schemaVersion: 2,
      snapshotSequence: this.fleet.shells.current(session.organizationId),
      projects: archived ? [] : projects,
      threads: archived ? [] : threads,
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
    if (!stream)
      return Effect.flatMap(
        Effect.tryPromise({ try: () => fleet.clientFor(threadId), catch: (error) => toDenied(error) }),
        (client) => {
          fleet.touch(threadId);
          return Effect.tap(client[method]!(payload) as Effect.Effect<unknown, unknown>, keep);
        },
      );
    const attach = (): Stream.Stream<unknown, unknown> =>
      Stream.unwrap(
        Effect.map(
          Effect.tryPromise({ try: () => fleet.clientFor(threadId), catch: (error) => toDenied(error) }),
          (client) =>
            Stream.concat(
              (client[method]!(payload) as Stream.Stream<unknown, unknown>).pipe(
                Stream.tap((value) => Effect.andThen(Effect.sync(() => fleet.touch(threadId)), keep(value))),
                Stream.catch((error) => (fleet.isAwake(threadId) ? Stream.fail(error) : Stream.empty)),
              ),
              Stream.unwrap(
                awakeOrGone(fleet, threadId).pipe(
                  Effect.map((awake) => (awake ? attach() : Stream.empty)),
                ),
              ),
            ),
        ),
      );
    return attach();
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

  private async launch(session: GatewaySession, payload: Record<string, unknown>) {
    if (!(await this.stillMember(session))) throw denied("berth: you are no longer a member of this organization.");
    const threadId = typeof payload.threadId === "string" ? payload.threadId : crypto.randomUUID();
    const projectId = String(payload.projectId ?? "");
    const project = await resolveProject(this.svc, session.organizationId, projectId);
    if (!project) throw denied("berth: that project is not one of your environments.");
    const refusal = await this.providerRefusal(project.environmentId, payload);
    if (refusal) throw denied(refusal);
    const existing = await this.svc.db.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.id, threadId));
    if (existing.length) throw denied("berth: that thread id is taken.");
    const started = await this.fleet
      .startThread({
        organizationId: session.organizationId,
        userId: session.userId,
        environmentId: project.environmentId,
        projectId,
        threadId,
      })
      .catch((error) => {
        throw toDenied(error);
      });
    const strategy = payload.workspaceStrategy as { type?: string; branch?: string } | undefined;
    const request = {
      ...payload,
      threadId,
      workspaceStrategy: {
        type: "existing_worktree",
        worktreePath: started.worktreePath,
        ...(strategy?.branch ? { branch: strategy.branch } : {}),
      },
    };
    try {
      return await Effect.runPromise(started.client["orchestration.launchThread"]!(request) as Effect.Effect<unknown, unknown>);
    } catch (error) {
      await this.fleet.deleteThread(threadId).catch(() => undefined);
      throw error;
    }
  }

  private native(session: GatewaySession, method: string, payload: Record<string, unknown>): unknown {
    if (method === "orchestration.launchThread") return this.nativeJson(session, method, payload);
    const stream = METHODS[method]?.stream ?? false;
    const gate = Effect.promise(() => this.stillMember(session));
    if (stream)
      return Stream.unwrap(
        Effect.map(gate, (ok) =>
          ok ? (this.nativeAnswer(session, method, payload) as Stream.Stream<unknown, unknown>) : Stream.fail(denied("berth: you are no longer a member of this organization.")),
        ),
      );
    return Effect.flatMap(gate, (ok) =>
      ok ? (this.nativeAnswer(session, method, payload) as Effect.Effect<unknown, unknown>) : Effect.fail(denied("berth: you are no longer a member of this organization.")),
    );
  }

  private nativeAnswer(session: GatewaySession, method: string, payload: Record<string, unknown>): unknown {
    const answer = this.nativeJson(session, method, payload);
    if (method === "orchestration.launchThread") return answer;
    if (Effect.isEffect(answer)) return Effect.map(answer as Effect.Effect<unknown, unknown>, (value) => fromJson(method, value));
    return (answer as Stream.Stream<unknown, unknown>).pipe(Stream.map((item) => fromJson(method, item)));
  }

  private nativeJson(session: GatewaySession, method: string, payload: Record<string, unknown>): unknown {
    switch (method) {
      case "server.getConfig":
        return Effect.promise(() => this.config(session));
      case "subscribeServerConfig":
        return Stream.concat(
          Stream.fromEffect(
            Effect.promise(async () => ({ version: 1, type: "snapshot", config: await this.config(session) })),
          ),
          Stream.never,
        );
      case "subscribeServerLifecycle": {
        const environment = descriptor(this.svc.config);
        return Stream.concat(
          Stream.fromIterable([
            { version: 1, sequence: 0, type: "welcome", payload: { environment, cwd: "/berth", projectName: "berth" } },
            { version: 1, sequence: 1, type: "ready", payload: { at: new Date().toISOString(), environment } },
          ]),
          Stream.never,
        );
      }
      case "server.getSettings":
        return Effect.succeed({});
      case "server.updateSettings":
        return Effect.fail(
          denied("berth: provider settings belong to the environment. Change them in berth, not in T3 Code."),
        );
      case "server.refreshProviders":
        return Effect.promise(async () => ({ providers: await this.providers(session.organizationId) }));
      case "server.getProviderRuntimeModeLimits":
        return Effect.succeed({ limits: [] });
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
        return Effect.fail(denied(`berth does not answer ${method}.`));
    }
  }

  handle(session: GatewaySession, method: string, rawPayload: unknown): unknown {
    const policy = METHODS[method];
    if (!policy) return Effect.fail(denied(`berth does not know ${method}.`));
    const stream = policy.stream;
    const payload = (rawPayload && typeof rawPayload === "object" ? rawPayload : {}) as Record<string, unknown>;
    if (JSON.stringify(rawPayload ?? null).length > MAX_PAYLOAD_BYTES) return this.deny(stream, "berth: the request is too large.");
    if (method === "assets.createUrl") return this.assetUrl(session, method, payload);
    switch (policy.policy) {
      case "deny":
        return this.deny(stream, `berth does not offer ${method}.`);
      case "static":
        return this.static(method, policy, stream);
      case "native":
        return this.native(session, method, payload);
      case "thread": {
        const threadId = payload.threadId;
        if (typeof threadId !== "string") return this.deny(stream, `berth needs a thread for ${method}.`);
        return this.guardThread(session, threadId, method, payload, stream);
      }
      case "path": {
        const path = pathOf(payload);
        if (path === null || !safePath(path)) return this.pathless(method, payload, policy, stream);
        const threadId = threadIdFromPath(path);
        if (threadId) return this.guardThread(session, threadId, method, payload, stream, path, policy.passive);
        return this.pathless(method, payload, policy, stream, path);
      }
    }
  }

  private assetUrl(session: GatewaySession, method: string, payload: Record<string, unknown>) {
    const target = assetThread(payload.resource);
    if (!target) return this.deny(false, "berth does not serve that kind of asset.");
    let threadId: string | null;
    let path: string | undefined;
    if ("threadId" in target) threadId = target.threadId;
    else {
      if (!safePath(target.cwd)) return this.deny(false, "berth needs a thread for that asset.");
      threadId = threadIdFromPath(target.cwd);
      path = target.cwd;
    }
    if (!threadId) return this.deny(false, "berth needs a thread for that asset.");
    const key = this.svc.config.masterKey ?? "";
    const owner = threadId;
    return (this.guardThread(session, owner, method, payload, false, path) as Effect.Effect<unknown, unknown>).pipe(
      Effect.flatMap((result) => {
        const value = result as { relativeUrl?: unknown };
        const wrapped = typeof value?.relativeUrl === "string" ? wrapAssetUrl(key, owner, value.relativeUrl) : null;
        return wrapped ? Effect.succeed({ ...value, relativeUrl: wrapped }) : Effect.fail(denied("berth could not serve that asset."));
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
    if (!policy.beforeThread) return this.deny(stream, `berth needs a thread for ${method}.`);
    if (path !== undefined && path !== "/berth" && projectIdFromPath(path) === null)
      return this.deny(stream, `berth needs a thread for ${method}.`);
    const answer = beforeThreadAnswer(method, payload);
    return answer ? this.static(method, answer, stream) : this.deny(stream, `berth needs a thread for ${method}.`);
  }

  private guardThread(
    session: GatewaySession,
    threadId: string,
    method: string,
    payload: Record<string, unknown>,
    stream: boolean,
    path?: string,
    passive?: boolean,
  ) {
    const check = Effect.promise(async () => {
      if (!(await this.stillMember(session))) return { own: null, refusal: null };
      const own = await this.ownThread(session, threadId);
      return { own, refusal: own ? await this.providerRefusal(own.thread.environmentId, payload) : null };
    }).pipe(
      Effect.flatMap(({ own, refusal }) => {
        if (!own) return Effect.fail(denied("berth: that thread is not yours."));
        if (refusal) return Effect.fail(denied(refusal));
        if (path !== undefined) {
          if (!own.root) return Effect.fail(denied("berth: that thread has no sandbox."));
          const workspace = `${threadRoot(own.root, threadId)}/workspace`;
          if (path !== workspace && !path.startsWith(`${workspace}/`))
            return Effect.fail(denied("berth: that path is outside the thread's workspace."));
        }
        if (method === "vcs.removeWorktree" && path !== undefined) return Effect.succeed("done" as const);
        if (passive && !this.fleet.isAwake(threadId)) return Effect.succeed("passive" as const);
        return Effect.succeed("forward" as const);
      }),
    );
    if (stream)
      return Stream.unwrap(
        Effect.map(check, (decision) => {
          if (decision === "passive") {
            const seen = this.remembered(session, threadId, method, payload);
            const later = Stream.unwrap(
              awakeOrGone(this.fleet, threadId).pipe(
                Effect.map((awake) =>
                  awake ? (this.forward(session, threadId, method, payload, true, true) as Stream.Stream<unknown, unknown>) : Stream.never,
                ),
              ),
            );
            return seen === undefined ? later : Stream.concat(Stream.make(seen), later);
          }
          return this.forward(session, threadId, method, payload, true, Boolean(passive)) as Stream.Stream<unknown, unknown>;
        }),
      );
    const call = Effect.flatMap(check, (decision) => {
      if (decision === "done") return Effect.succeed(null);
      if (decision === "passive") {
        const seen = this.remembered(session, threadId, method, payload);
        if (seen !== undefined) return Effect.succeed(seen);
        const answer = beforeThreadAnswer(method, payload);
        return Effect.sync(() => fromJson(method, answer && "answer" in answer ? answer.answer : null));
      }
      return this.forward(session, threadId, method, payload, false, Boolean(passive)) as Effect.Effect<unknown, unknown>;
    });
    return keepsOrder(method) ? this.lane(session, threadId).withPermits(1)(call) : call;
  }

  async threadsFor(session: GatewaySession, ids: readonly string[]) {
    if (!ids.length) return [];
    return this.svc.db
      .select({ id: schema.thread.id })
      .from(schema.thread)
      .where(
        and(
          inArray(schema.thread.id, [...ids]),
          eq(schema.thread.organizationId, session.organizationId),
          eq(schema.thread.ownerUserId, session.userId),
        ),
      );
  }
}

function toDenied(error: unknown) {
  if (error instanceof EnvironmentAuthorizationError) return error;
  if (error instanceof BerthError) return denied(`berth: ${error.message}`);
  return denied(`berth: ${error instanceof Error ? error.message : String(error)}`);
}

