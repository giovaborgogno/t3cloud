import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import * as Schema from "effect/Schema";
import { OrchestrationProjectShell } from "../vendor/t3code/packages/contracts/src/orchestrationProject.ts";
import { OrchestrationV2ThreadShell } from "../vendor/t3code/packages/contracts/src/orchestrationV2.ts";
import { WsRpcGroup } from "../vendor/t3code/packages/contracts/src/rpc.ts";
import type { SandboxDriver, SandboxSecret } from "./drivers/types.ts";

const SHELL = "orchestration.subscribeShell";

type Status = "running" | "stopped" | "starting" | "stopping";

interface Sandbox {
  readonly id: string;
  readonly name: string;
  readonly handle: string | null;
  readonly workspace: string | null;
  readonly environment: Environment;
  readonly session: string | null;
  token: string;
  ws: string;
  http: string;
  status: Status;
  lastActivity: number;
  projects: Map<string, any>;
  threads: Map<string, { location: "active" | "archive"; thread: any }>;
}

export interface Environment {
  repo?: string;
  setup?: string;
  vars?: Record<string, string>;
  secrets?: SandboxSecret[];
  allow?: string[];
  image?: { id: string; workspace: string };
}

export interface SecretInput {
  env: string;
  value: string;
  host: string;
  header?: string;
}

interface Live {
  readonly client: any;
  readonly scope: Scope.Closeable;
}

interface Stored {
  id: string;
  name: string;
  handle: string;
  workspace: string;
  token: string;
  environment?: Environment;
  session?: string | null;
  settings?: number;
  projects?: any[];
  threads?: Array<{ location: "active" | "archive"; thread: any }>;
}

export interface HomeServer {
  readonly ws: string;
  readonly http: string;
  readonly token: string;
}

export class SandboxAsleep extends Error {
  constructor(readonly sandboxId: string) {
    super(`sandbox ${sandboxId} is asleep`);
  }
}

const projectJson = Schema.toCodecJson(OrchestrationProjectShell);
const threadJson = Schema.toCodecJson(OrchestrationV2ThreadShell);
const storedProject = {
  write: Schema.encodeUnknownSync(projectJson),
  read: Schema.decodeUnknownSync(projectJson),
};
const storedThread = {
  write: Schema.encodeUnknownSync(threadJson),
  read: Schema.decodeUnknownSync(threadJson),
};

function readStored<A>(entries: unknown[] | undefined, read: (entry: unknown) => A): A[] {
  const out: A[] = [];
  for (const entry of entries ?? []) {
    try {
      out.push(read(entry));
    } catch {
      continue;
    }
  }
  return out;
}

const SETTINGS = "server.updateSettings";
const settingsJson = Schema.toCodecJson((WsRpcGroup as any).requests.get(SETTINGS).payloadSchema);
const storedSettings = {
  write: Schema.encodeUnknownSync(settingsJson as any),
  read: Schema.decodeUnknownSync(settingsJson as any),
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Sandboxes {
  static readonly HOME = "home";
  private readonly sandboxes = new Map<string, Sandbox>();
  private readonly live = new Map<string, Live>();
  private readonly transitions = new Map<string, Promise<void>>();
  private readonly waiters = new Map<string, Array<() => void>>();
  private readonly events = Effect.runSync(PubSub.unbounded<any>());
  private sequence = 0;
  private readonly claims = new Map<string, string>();
  private readonly keptAlive = new Map<string, number>();
  private settingsLog: unknown[] = [];
  private readonly settingsApplied = new Map<string, number>();
  private readonly settingsSync = new Map<string, Promise<void>>();

  constructor(
    private readonly driver: SandboxDriver,
    private readonly home: HomeServer,
    private readonly statePath: string,
    private readonly idleMs: number,
    private readonly settingsPath: string,
  ) {}

  async boot() {
    this.sandboxes.set(
      Sandboxes.HOME,
      this.record(Sandboxes.HOME, "home", null, null, this.home.token, this.home, {}, null),
    );
    await this.connect(Sandboxes.HOME);
    const stored: Stored[] = await readFile(this.statePath, "utf8").then(JSON.parse, () => []);
    this.settingsLog = await readFile(this.settingsPath, "utf8").then(JSON.parse, () => []);
    for (const entry of stored) {
      const sandbox = this.record(
        entry.id,
        entry.name,
        entry.handle,
        entry.workspace,
        entry.token,
        { ws: "", http: "" },
        entry.environment ?? {},
        entry.session ?? null,
      );
      sandbox.status = "stopped";
      this.settingsApplied.set(entry.id, entry.settings ?? 0);
      for (const project of readStored(entry.projects, storedProject.read) as any[])
        sandbox.projects.set(project.id, project);
      for (const known of readStored(entry.threads, (raw: any) => ({
        location: raw.location as "active" | "archive",
        thread: storedThread.read(raw.thread) as any,
      })))
        sandbox.threads.set(known.thread.id, known);
      this.sandboxes.set(entry.id, sandbox);
      const running = await this.driver.isRunning(entry.handle).catch(() => false);
      if (running) await this.resume(entry.id);
    }
    setInterval(() => void this.sweep(), 1000);
  }

  list() {
    return [...this.sandboxes.values()].map((sandbox) => ({
      id: sandbox.id,
      name: sandbox.name,
      kind: !sandbox.handle ? "hub" : sandbox.session ? "session" : "environment",
      status: sandbox.status,
      projects: sandbox.projects.size,
      threads: sandbox.threads.size,
      idleSeconds: Math.round((Date.now() - sandbox.lastActivity) / 1000),
    }));
  }

  ownerOfThread(threadId: string) {
    for (const sandbox of this.sandboxes.values())
      if (sandbox.threads.has(threadId)) return sandbox.id;
    const claimed = this.claims.get(threadId);
    return claimed && this.sandboxes.has(claimed) ? claimed : undefined;
  }

  ownerOfProject(projectId: string) {
    for (const sandbox of this.sandboxes.values())
      if (!sandbox.session && sandbox.projects.has(projectId)) return sandbox.id;
    const claimed = this.claims.get(projectId);
    return claimed && this.sandboxes.has(claimed) ? claimed : undefined;
  }

  ownerOfPath(path: string) {
    for (const sandbox of this.sandboxes.values()) {
      if (sandbox.workspace && (path === sandbox.workspace || path.startsWith(`${sandbox.workspace}/`)))
        return sandbox.id;
      for (const { thread } of sandbox.threads.values())
        if (thread.worktreePath && (path === thread.worktreePath || path.startsWith(`${thread.worktreePath}/`)))
          return sandbox.id;
      if (sandbox.session) continue;
      for (const project of sandbox.projects.values()) {
        if (path === project.workspaceRoot || path.startsWith(`${project.workspaceRoot}/`))
          return sandbox.id;
      }
    }
    return undefined;
  }

  touch(id: string) {
    const sandbox = this.sandboxes.get(id);
    if (sandbox) sandbox.lastActivity = Date.now();
  }

  statusOf(id: string) {
    return this.sandboxes.get(id)?.status;
  }

  async client(id: string, wake: boolean): Promise<any> {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox) throw new Error(`unknown sandbox ${id}`);
    await this.transitions.get(id);
    if (sandbox.status === "stopped") {
      if (!wake) throw new SandboxAsleep(id);
      await this.resume(id);
    }
    if (wake) this.touch(id);
    return this.live.get(id)!.client;
  }

  whenRunning(id: string): Promise<any> {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox) return Promise.reject(new Error(`unknown sandbox ${id}`));
    if (sandbox.status === "running") return Promise.resolve(this.live.get(id)!.client);
    return new Promise<void>((resolve) => {
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]);
    }).then(() => this.whenRunning(id));
  }

  shell() {
    const manager = this;
    return Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(manager.events);
        return Stream.concat(
          Stream.fromIterable([manager.snapshot(), { kind: "synchronized" }]),
          Stream.fromSubscription(subscription),
        );
      }),
    );
  }

  async create(
    name: string,
    options: {
      repo?: string;
      setup?: string;
      vars?: Record<string, string>;
      allow?: string[];
      secrets?: SecretInput[];
      mutation?: Record<string, unknown>;
    } = {},
  ) {
    const environment: Environment = {
      repo: options.repo,
      setup: options.setup,
      vars: options.vars,
      allow: options.allow?.length ? options.allow : undefined,
      secrets: [],
    };
    try {
      for (const secret of options.secrets ?? []) {
        if (!this.driver.storeSecret)
          throw new Error(`the ${this.driver.name} driver cannot keep secrets out of the sandbox`);
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(secret.env) || !/^[a-z0-9.-]+$/.test(secret.host))
          throw new Error(`secret ${secret.env} needs a variable name and a plain host`);
        const stored = await this.driver.storeSecret(
          `berth-${secret.env.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`,
          secret.value,
        );
        environment.secrets!.push({
          env: secret.env,
          host: secret.host,
          header: secret.header ?? "Authorization",
          prefix: secret.header ? "" : "Bearer ",
          ...stored,
        });
      }
      return await this.provision(name, environment, null, {
        projectId: crypto.randomUUID(),
        title: name,
        ...options.mutation,
      });
    } catch (error) {
      await this.forget(environment);
      throw error;
    }
  }

  private async forget(environment: Environment) {
    for (const secret of environment.secrets ?? [])
      await this.driver.forgetSecret?.(secret.id).catch(console.error);
    if (environment.image) await this.driver.forgetImage?.(environment.image.id).catch(console.error);
  }

  async session(projectId: string) {
    const baseId = this.ownerOfProject(projectId);
    const base = baseId ? this.sandboxes.get(baseId) : undefined;
    if (!base?.handle) throw new Error(`no environment owns project ${projectId}`);
    const title = String(base.projects.get(projectId)?.title ?? base.name);
    return this.provision(`${base.name} session`, base.environment, base.id, { projectId, title });
  }

  hasEnvironment(projectId: string) {
    const owner = this.ownerOfProject(projectId);
    return Boolean(owner && this.sandboxes.get(owner)?.handle);
  }

  private async provision(
    name: string,
    environment: Environment,
    session: string | null,
    project: Record<string, unknown>,
  ) {
    if (environment.repo && !/^[A-Za-z0-9@:/._~+-]+$/.test(environment.repo))
      throw new Error("repo must be a plain git URL");
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "sandbox";
    const id = `${slug.slice(0, 24)}-${crypto.randomUUID().slice(0, 6)}`;
    const workspace = `/berth/${id}/workspace`;
    const { handle, image } = await this.driver.create({
      id,
      workspace,
      repo: environment.repo,
      setup: environment.setup,
      env: environment.vars,
      secrets: environment.secrets,
      allow: environment.allow,
      image: session ? environment.image : undefined,
      capture: !session,
    });
    if (image) environment.image = { id: image, workspace };
    const sandbox = this.record(id, name, handle, workspace, "", { ws: "", http: "" }, environment, session);
    sandbox.status = "starting";
    this.sandboxes.set(id, sandbox);
    try {
      Object.assign(sandbox, await this.driver.endpoint(handle));
      await this.untilHttp(`${sandbox.http}/`, {});
      sandbox.token = await this.driver.issueToken(handle);
      await this.untilReady(sandbox);
      await this.connect(id);
      await this.persist();
      const client = this.live.get(id)!.client;
      if (!session) this.claims.set(String(project.projectId), id);
      const result = await Effect.runPromise(
        client["projects.mutate"]({
          type: "project.create",
          commandId: crypto.randomUUID(),
          ...project,
          workspaceRoot: workspace,
        }),
      );
      console.log(`[berth] ${id} created`);
      return { id, workspace, result };
    } catch (error) {
      await this.disconnect(id);
      this.sandboxes.delete(id);
      await this.driver.delete(handle).catch(() => undefined);
      await this.persist();
      throw error;
    }
  }

  async updateSettings(payload: unknown) {
    const result = await Effect.runPromise(this.live.get(Sandboxes.HOME)!.client[SETTINGS](payload));
    this.settingsLog.push(storedSettings.write(payload));
    await writeFile(this.settingsPath, JSON.stringify(this.settingsLog), { mode: 0o600 });
    for (const sandbox of this.sandboxes.values())
      if (sandbox.handle && sandbox.status === "running") void this.syncSettings(sandbox.id);
    return result;
  }

  private syncSettings(id: string) {
    const next = (this.settingsSync.get(id) ?? Promise.resolve()).then(async () => {
      const client = this.live.get(id)?.client;
      if (!client) return;
      let applied = this.settingsApplied.get(id) ?? 0;
      while (applied < this.settingsLog.length) {
        const { sparseResult: _sparse, settingsDefaultsDigest: _digest, ...payload } = storedSettings.read(
          this.settingsLog[applied],
        ) as any;
        await Effect.runPromise(client[SETTINGS](payload)).catch((error) =>
          console.error(`[berth] ${id} refused a settings change: ${String(error).slice(0, 200)}`),
        );
        this.settingsApplied.set(id, ++applied);
      }
      await this.persist();
    });
    const settled = next.catch(console.error);
    this.settingsSync.set(id, settled);
    return settled;
  }

  claimThread(threadId: string, id: string) {
    this.claims.set(threadId, id);
  }

  async remove(id: string) {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox?.handle) throw new Error(`unknown sandbox ${id}`);
    for (const other of [...this.sandboxes.values()])
      if (other.session === id) await this.remove(other.id).catch(console.error);
    await this.disconnect(id);
    await this.driver.delete(sandbox.handle);
    if (!sandbox.session) await this.forget(sandbox.environment);
    for (const [threadId, entry] of sandbox.threads)
      this.publish({ kind: "thread.removed", location: entry.location, threadId });
    if (!sandbox.session)
      for (const projectId of sandbox.projects.keys())
        this.publish({ kind: "project.removed", projectId });
    this.sandboxes.delete(id);
    await this.persist();
  }

  suspend(id: string) {
    return this.transition(id, async (sandbox) => {
      if (sandbox.status !== "running" || !sandbox.handle) return;
      sandbox.status = "stopping";
      await this.disconnect(id);
      await this.driver.stop(sandbox.handle);
      sandbox.status = "stopped";
      await this.persist();
      console.log(`[berth] ${id} asleep`);
    });
  }

  resume(id: string) {
    return this.transition(id, async (sandbox) => {
      if (sandbox.status === "running" || !sandbox.handle) return;
      const started = Date.now();
      sandbox.status = "starting";
      if (!(await this.driver.isRunning(sandbox.handle))) await this.driver.start(sandbox.handle);
      Object.assign(sandbox, await this.driver.endpoint(sandbox.handle));
      await this.untilReady(sandbox);
      await this.connect(id);
      console.log(`[berth] ${id} awake in ${Date.now() - started} ms`);
    });
  }

  private record(
    id: string,
    name: string,
    handle: string | null,
    workspace: string | null,
    token: string,
    endpoint: { ws: string; http: string },
    environment: Environment,
    session: string | null,
  ): Sandbox {
    return {
      id,
      name,
      handle,
      workspace,
      environment,
      session,
      token,
      ws: endpoint.ws,
      http: endpoint.http,
      status: "starting",
      lastActivity: Date.now(),
      projects: new Map(),
      threads: new Map(),
    };
  }

  private transition(id: string, step: (sandbox: Sandbox) => Promise<void>) {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox) return Promise.reject(new Error(`unknown sandbox ${id}`));
    const next = (this.transitions.get(id) ?? Promise.resolve()).then(() => step(sandbox));
    const settled = next.catch(() => undefined);
    this.transitions.set(id, settled);
    void settled.then(() => {
      if (this.transitions.get(id) === settled) this.transitions.delete(id);
    });
    return next;
  }

  private async connect(id: string) {
    const sandbox = this.sandboxes.get(id)!;
    const scope = Effect.runSync(Scope.make());
    const protocol = RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Layer.mergeAll(
          Socket.layerWebSocket(`${sandbox.ws}/ws?orchestrationProtocol=2`).pipe(
            Layer.provide(
              Layer.succeed(
                Socket.WebSocketConstructor,
                (url: string) =>
                  new WebSocket(url, {
                    headers: { authorization: `Bearer ${sandbox.token}` },
                  } as any),
              ),
            ),
          ),
          RpcSerialization.layerJson,
        ),
      ),
    );
    const context = await Effect.runPromise(Layer.buildWithScope(protocol, scope));
    const client: any = await Effect.runPromise(
      RpcClient.make(WsRpcGroup).pipe(
        Effect.provide(context),
        Effect.provideService(Scope.Scope, scope),
      ),
    );
    this.live.set(id, { client, scope });
    if (sandbox.handle) await this.syncSettings(id);
    sandbox.status = "running";
    sandbox.lastActivity = Date.now();
    Effect.runFork(
      Stream.runForEach(client[SHELL]({}) as Stream.Stream<any>, (item) =>
        Effect.sync(() => this.apply(sandbox, item)),
      ).pipe(Effect.provideService(Scope.Scope, scope), Effect.ignore) as any,
    );
    for (const resolve of this.waiters.get(id) ?? []) resolve();
    this.waiters.delete(id);
  }

  private async disconnect(id: string) {
    const live = this.live.get(id);
    this.live.delete(id);
    if (live) await Effect.runPromise(Scope.close(live.scope, Exit.void));
  }

  private apply(sandbox: Sandbox, item: any) {
    sandbox.lastActivity = Date.now();
    if (item.kind === "snapshot") {
      const fresh = new Map<string, { location: "active" | "archive"; thread: any }>();
      for (const thread of item.snapshot.threads)
        fresh.set(thread.id, { location: "active", thread });
      for (const thread of item.snapshot.archivedThreads)
        fresh.set(thread.id, { location: "archive", thread });
      for (const project of item.snapshot.projects) {
        sandbox.projects.set(project.id, project);
        if (!sandbox.session) this.publish({ kind: "project.updated", project });
      }
      for (const [threadId, entry] of fresh) {
        sandbox.threads.set(threadId, entry);
        this.publish({ kind: "thread.updated", location: entry.location, thread: entry.thread });
      }
      return;
    }
    if (sandbox.session && item.kind.startsWith("project.")) {
      if (item.kind === "project.updated") sandbox.projects.set(item.project.id, item.project);
      return;
    }
    if (sandbox.session && item.kind === "thread.removed") {
      sandbox.threads.delete(item.threadId);
      this.publish(item);
      if (sandbox.threads.size === 0)
        setTimeout(() => void this.remove(sandbox.id).catch(console.error), 2000);
      return;
    }
    if (item.kind === "project.updated") sandbox.projects.set(item.project.id, item.project);
    else if (item.kind === "project.removed") {
      sandbox.projects.delete(item.projectId);
      if (sandbox.handle && sandbox.projects.size === 0) {
        this.publish(item);
        setTimeout(() => void this.remove(sandbox.id).catch(console.error), 2000);
        return;
      }
    }
    else if (item.kind === "thread.updated")
      sandbox.threads.set(item.thread.id, { location: item.location, thread: item.thread });
    else if (item.kind === "thread.patched") {
      const known = sandbox.threads.get(item.threadId);
      if (known) known.thread = { ...known.thread, ...item.patch };
      if (known) known.location = item.location;
    } else if (item.kind === "thread.removed") sandbox.threads.delete(item.threadId);
    else return;
    this.publish(item);
  }

  private publish(item: any) {
    Effect.runFork(PubSub.publish(this.events, { ...item, sequence: ++this.sequence }));
  }

  private snapshot() {
    const entries = [...this.sandboxes.values()].flatMap((sandbox) => [
      ...sandbox.threads.values(),
    ]);
    return {
      kind: "snapshot",
      snapshot: {
        schemaVersion: 2,
        snapshotSequence: this.sequence,
        threads: entries
          .filter((entry) => entry.location === "active")
          .map((entry) => entry.thread),
        archivedThreads: entries
          .filter((entry) => entry.location === "archive")
          .map((entry) => entry.thread),
        projects: [...this.sandboxes.values()]
          .filter((sandbox) => !sandbox.session)
          .flatMap((sandbox) => [...sandbox.projects.values()]),
      },
    };
  }

  private async sweep() {
    for (const sandbox of this.sandboxes.values()) {
      if (!sandbox.handle || sandbox.status !== "running" || this.transitions.has(sandbox.id))
        continue;
      if (this.driver.keepAlive && Date.now() - (this.keptAlive.get(sandbox.id) ?? 0) > 120_000) {
        this.keptAlive.set(sandbox.id, Date.now());
        void this.driver.keepAlive(sandbox.handle).catch(console.error);
      }
      const busy = [...sandbox.threads.values()].some((entry) => entry.thread.activeRunId);
      if (busy) sandbox.lastActivity = Date.now();
      else if (Date.now() - sandbox.lastActivity > this.idleMs)
        await this.suspend(sandbox.id).catch(console.error);
    }
  }

  private async untilReady(sandbox: Sandbox) {
    await this.untilHttp(`${sandbox.http}/api/orchestration/shell`, {
      authorization: `Bearer ${sandbox.token}`,
      "x-t3-orchestration-protocol": "2",
    });
  }

  private async untilHttp(url: string, headers: Record<string, string>) {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const ok = await fetch(url, { headers }).then(
        (response) => response.ok,
        () => false,
      );
      if (ok) return;
      await sleep(150);
    }
    throw new Error(`timed out waiting for ${url}`);
  }

  private async persist() {
    const stored: Stored[] = [...this.sandboxes.values()]
      .filter((sandbox) => sandbox.handle && sandbox.workspace)
      .map((sandbox) => ({
        id: sandbox.id,
        name: sandbox.name,
        handle: sandbox.handle!,
        workspace: sandbox.workspace!,
        token: sandbox.token,
        environment: sandbox.environment,
        session: sandbox.session,
        settings: this.settingsApplied.get(sandbox.id) ?? 0,
        projects: [...sandbox.projects.values()].map((project) => storedProject.write(project)),
        threads: [...sandbox.threads.values()].map((known) => ({
          location: known.location,
          thread: storedThread.write(known.thread),
        })),
      }));
    await mkdir(dirname(this.statePath), { recursive: true });
    await writeFile(this.statePath, JSON.stringify(stored, null, 2), { mode: 0o600 });
  }
}
