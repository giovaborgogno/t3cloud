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
import type { SandboxDriver, SandboxSpec } from "./drivers/types.ts";
import { Store, type EnvironmentRecord, type SecretRule } from "./store.ts";

const SHELL = "orchestration.subscribeShell";
const SETTINGS = "server.updateSettings";

type Status = "running" | "stopped" | "starting" | "stopping";

interface Sandbox {
  readonly id: string;
  readonly environmentId: string;
  readonly name: string;
  readonly handle: string | null;
  readonly workspace: string | null;
  readonly session: boolean;
  token: string;
  ws: string;
  http: string;
  status: Status;
  lastActivity: number;
  settingsApplied: number;
  projects: Map<string, any>;
  threads: Map<string, { location: "active" | "archive"; thread: any }>;
}

interface Live {
  readonly client: any;
  readonly scope: Scope.Closeable;
}

export interface HomeServer {
  readonly ws: string;
  readonly http: string;
  readonly token: string;
}

export interface SecretInput {
  name: string;
  value?: string;
  mode: "inside" | "outbound";
  rules?: SecretRule[];
  placeholder?: string | null;
}

export interface EnvironmentInput {
  name: string;
  repo?: string | null;
  setup?: string | null;
  vars?: Record<string, string>;
  allow?: string[] | null;
  secrets?: SecretInput[];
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
const settingsJson = Schema.toCodecJson((WsRpcGroup as any).requests.get(SETTINGS).payloadSchema);
const storedSettings = {
  write: Schema.encodeUnknownSync(settingsJson as any),
  read: Schema.decodeUnknownSync(settingsJson as any),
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

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOST = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const HEADER = /^[A-Za-z0-9-]+$/;

export function renderRule(format: string, value: string) {
  return format
    .replaceAll("{basic}", Buffer.from(`x-access-token:${value}`).toString("base64"))
    .replaceAll("{value}", value);
}

function checkSecret(secret: SecretInput) {
  if (!VARIABLE.test(secret.name)) throw new Error(`"${secret.name}" is not a variable name`);
  if (secret.mode !== "inside" && secret.mode !== "outbound")
    throw new Error(`secret ${secret.name} needs a mode: inside or outbound`);
  if (secret.mode === "outbound") {
    if (!secret.rules?.length) throw new Error(`secret ${secret.name} needs at least one host`);
    for (const rule of secret.rules)
      if (!HOST.test(rule.host) || !HEADER.test(rule.header) || !rule.format.includes("{"))
        throw new Error(`secret ${secret.name} has an invalid host rule`);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Sandboxes {
  static readonly HOME = "home";

  static isSessionWorkspace(path: unknown) {
    return (
      typeof path === "string" && /^\/berth\/[a-z0-9-]+-chat-[0-9a-f]{6}\/workspace\/?$/.test(path)
    );
  }
  private readonly sandboxes = new Map<string, Sandbox>();
  private readonly environments = new Map<string, EnvironmentRecord>();
  private readonly live = new Map<string, Live>();
  private readonly transitions = new Map<string, Promise<void>>();
  private readonly waiters = new Map<string, Array<() => void>>();
  private readonly builds = new Map<string, Promise<unknown>>();
  private readonly events = Effect.runSync(PubSub.unbounded<any>());
  private sequence = 0;
  private readonly claims = new Map<string, string>();
  private readonly keptAlive = new Map<string, number>();
  private readonly dirty = new Set<string>();
  private settingsLog: unknown[] = [];
  private readonly settingsSync = new Map<string, Promise<void>>();

  constructor(
    private readonly driver: SandboxDriver,
    private readonly home: HomeServer,
    private readonly store: Store,
    private readonly idleMs: number,
  ) {}

  async boot() {
    this.sandboxes.set(
      Sandboxes.HOME,
      this.record({
        id: Sandboxes.HOME,
        environmentId: "",
        name: "home",
        handle: null,
        workspace: null,
        session: false,
        token: this.home.token,
        settingsApplied: 0,
      }),
    );
    Object.assign(this.sandboxes.get(Sandboxes.HOME)!, { ws: this.home.ws, http: this.home.http });
    await this.connect(Sandboxes.HOME);
    this.settingsLog = await this.store.settingsLog();
    for (const environment of await this.store.environments()) {
      if (environment.status === "building") {
        environment.status = "failed";
        environment.error = "the hub stopped while this environment was building";
        await this.store.saveEnvironment(environment);
      }
      this.environments.set(environment.id, environment);
    }
    for (const entry of await this.store.sandboxes()) {
      const sandbox = this.record(entry);
      sandbox.status = "stopped";
      for (const project of readStored(entry.projects, storedProject.read) as any[])
        sandbox.projects.set(project.id, project);
      for (const known of readStored(entry.threads, (raw: any) => ({
        location: raw.location as "active" | "archive",
        thread: storedThread.read(raw.thread) as any,
      })))
        sandbox.threads.set(known.thread.id, known);
      this.sandboxes.set(entry.id, sandbox);
      const running = await this.driver.isRunning(entry.handle).catch(() => false);
      if (running) await this.resume(entry.id).catch(console.error);
    }
    setInterval(() => void this.sweep(), 1000);
    setInterval(() => void this.flush(), 2000);
  }

  list() {
    return [...this.sandboxes.values()].map((sandbox) => ({
      id: sandbox.id,
      environment: this.environments.get(sandbox.environmentId)?.name ?? null,
      kind: !sandbox.handle ? "hub" : sandbox.session ? "chat" : "environment",
      status: sandbox.status,
      threads: sandbox.threads.size,
      idleSeconds: Math.round((Date.now() - sandbox.lastActivity) / 1000),
    }));
  }

  async describe() {
    const secrets = await this.store.secrets();
    return {
      credentials: secrets.filter((secret) => secret.scope === Store.GLOBAL),
      environments: [...this.environments.values()].map((environment) => ({
        ...environment,
        image: Boolean(environment.image),
        secrets: secrets.filter((secret) => secret.scope === environment.id),
        chats: [...this.sandboxes.values()].filter(
          (sandbox) => sandbox.session && sandbox.environmentId === environment.id,
        ).length,
      })),
      sandboxes: this.list(),
    };
  }

  ownerOfThread(threadId: string) {
    for (const sandbox of this.sandboxes.values())
      if (sandbox.threads.has(threadId)) return sandbox.id;
    const claimed = this.claims.get(threadId);
    return claimed && this.sandboxes.has(claimed) ? claimed : undefined;
  }

  ownerOfProject(projectId: string) {
    for (const environment of this.environments.values())
      if (environment.projectId === projectId && environment.baseId) return environment.baseId;
    for (const sandbox of this.sandboxes.values())
      if (!sandbox.session && sandbox.projects.has(projectId)) return sandbox.id;
    const claimed = this.claims.get(projectId);
    return claimed && this.sandboxes.has(claimed) ? claimed : undefined;
  }

  hasEnvironment(projectId: string) {
    return [...this.environments.values()].some(
      (environment) => environment.projectId === projectId && environment.image,
    );
  }

  ownerOfPath(path: string) {
    const inside = (root: string | null | undefined) =>
      Boolean(root) && (path === root || path.startsWith(`${root}/`));
    for (const sandbox of this.sandboxes.values()) {
      if (inside(sandbox.workspace)) return sandbox.id;
      for (const { thread } of sandbox.threads.values())
        if (inside(thread.worktreePath)) return sandbox.id;
      if (sandbox.session) continue;
      for (const project of sandbox.projects.values())
        if (inside(project.workspaceRoot)) return sandbox.id;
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

  async setCredential(secret: SecretInput) {
    checkSecret(secret);
    await this.store.setSecret({
      scope: Store.GLOBAL,
      name: secret.name,
      mode: secret.mode,
      rules: secret.mode === "outbound" ? secret.rules! : [],
      placeholder: secret.placeholder ?? null,
      value: secret.value,
    });
  }

  removeCredential(name: string) {
    return this.store.deleteSecret(Store.GLOBAL, name);
  }

  async createEnvironment(
    input: EnvironmentInput,
    options: { mutation?: Record<string, unknown>; wait?: boolean } = {},
  ) {
    const name = input.name.trim();
    if (!name) throw new Error("an environment needs a name");
    if (input.repo && !/^[A-Za-z0-9@:/._~+-]+$/.test(input.repo))
      throw new Error("repo must be a plain git URL");
    for (const secret of input.secrets ?? []) checkSecret(secret);
    for (const variable of Object.keys(input.vars ?? {}))
      if (!VARIABLE.test(variable)) throw new Error(`"${variable}" is not a variable name`);
    for (const host of input.allow ?? [])
      if (!HOST.test(host)) throw new Error(`"${host}" is not a host name`);
    const environment: EnvironmentRecord = {
      id: `${this.slug(name)}-${crypto.randomUUID().slice(0, 6)}`,
      name,
      projectId: String(options.mutation?.projectId ?? crypto.randomUUID()),
      repo: input.repo || null,
      setup: input.setup || null,
      vars: input.vars ?? {},
      allow: input.allow?.length ? input.allow : null,
      image: null,
      baseId: null,
      status: "building",
      error: null,
    };
    this.environments.set(environment.id, environment);
    await this.store.saveEnvironment(environment);
    for (const secret of input.secrets ?? []) await this.saveSecret(environment.id, secret);
    const build = this.build(environment.id, options.mutation);
    if (!options.wait) return { environment, result: undefined };
    const result = await build;
    if (environment.status === "failed") {
      await this.deleteEnvironment(environment.id);
      throw new Error(environment.error ?? "the environment failed to build");
    }
    return { environment, result };
  }

  async updateEnvironment(id: string, input: Partial<EnvironmentInput> & { rebuild?: boolean }) {
    const environment = this.environments.get(id);
    if (!environment) throw new Error(`unknown environment ${id}`);
    if (this.builds.has(id)) throw new Error("the environment is still building");
    if (input.repo && !/^[A-Za-z0-9@:/._~+-]+$/.test(input.repo))
      throw new Error("repo must be a plain git URL");
    for (const variable of Object.keys(input.vars ?? {}))
      if (!VARIABLE.test(variable)) throw new Error(`"${variable}" is not a variable name`);
    for (const host of input.allow ?? [])
      if (!HOST.test(host)) throw new Error(`"${host}" is not a host name`);
    for (const secret of input.secrets ?? []) checkSecret(secret);
    const rebuild =
      input.rebuild ||
      (input.repo !== undefined && (input.repo || null) !== environment.repo) ||
      (input.setup !== undefined && (input.setup || null) !== environment.setup);
    if (input.name?.trim()) environment.name = input.name.trim();
    if (input.repo !== undefined) environment.repo = input.repo || null;
    if (input.setup !== undefined) environment.setup = input.setup || null;
    if (input.vars) environment.vars = input.vars;
    if (input.allow !== undefined) environment.allow = input.allow?.length ? input.allow : null;
    if (input.secrets) {
      const keep = new Set(input.secrets.map((secret) => secret.name));
      for (const existing of await this.store.secrets(id))
        if (!keep.has(existing.name)) await this.store.deleteSecret(id, existing.name);
      for (const secret of input.secrets) await this.saveSecret(id, secret);
    }
    if (rebuild) environment.status = "building";
    await this.store.saveEnvironment(environment);
    if (rebuild) void this.build(id);
    return environment;
  }

  async deleteEnvironment(id: string) {
    const environment = this.environments.get(id);
    if (!environment) throw new Error(`unknown environment ${id}`);
    await this.builds.get(id)?.catch(() => undefined);
    for (const sandbox of [...this.sandboxes.values()])
      if (sandbox.environmentId === id && sandbox.session)
        await this.remove(sandbox.id).catch(console.error);
    if (environment.baseId && this.sandboxes.has(environment.baseId))
      await this.remove(environment.baseId).catch(console.error);
    if (environment.image)
      await this.driver.forgetImage?.(environment.image.id).catch(console.error);
    this.environments.delete(id);
    await this.store.deleteEnvironment(id);
  }

  async session(projectId: string) {
    const environment = [...this.environments.values()].find(
      (candidate) => candidate.projectId === projectId,
    );
    if (!environment?.image) throw new Error(`no ready environment for project ${projectId}`);
    const base = environment.baseId ? this.sandboxes.get(environment.baseId) : undefined;
    const title = String(base?.projects.get(projectId)?.title ?? environment.name);
    return this.provision(environment, true, { projectId, title });
  }

  async updateSettings(payload: unknown) {
    const result = await Effect.runPromise(
      this.live.get(Sandboxes.HOME)!.client[SETTINGS](payload),
    );
    const stored = storedSettings.write(payload);
    this.settingsLog.push(stored);
    await this.store.appendSettings(stored);
    for (const sandbox of this.sandboxes.values())
      if (sandbox.handle && sandbox.status === "running") void this.syncSettings(sandbox.id);
    return result;
  }

  claimThread(threadId: string, id: string) {
    this.claims.set(threadId, id);
  }

  async remove(id: string, options: { quiet?: boolean } = {}) {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox?.handle) throw new Error(`unknown sandbox ${id}`);
    await this.disconnect(id);
    await this.driver.delete(sandbox.handle).catch(console.error);
    for (const [threadId, entry] of sandbox.threads)
      this.publish({ kind: "thread.removed", location: entry.location, threadId });
    if (!sandbox.session && !options.quiet)
      for (const projectId of sandbox.projects.keys())
        this.publish({ kind: "project.removed", projectId });
    this.sandboxes.delete(id);
    this.dirty.delete(id);
    await this.store.deleteSandbox(id);
  }

  suspend(id: string) {
    return this.transition(id, async (sandbox) => {
      if (sandbox.status !== "running" || !sandbox.handle) return;
      sandbox.status = "stopping";
      await this.disconnect(id);
      await this.driver.stop(sandbox.handle);
      sandbox.status = "stopped";
      await this.save(sandbox);
      console.log(`[berth] ${id} asleep`);
    });
  }

  resume(id: string) {
    return this.transition(id, async (sandbox) => {
      if (sandbox.status === "running" || !sandbox.handle) return;
      const started = Date.now();
      sandbox.status = "starting";
      try {
        if (!(await this.driver.isRunning(sandbox.handle))) await this.driver.start(sandbox.handle);
        Object.assign(sandbox, await this.driver.endpoint(sandbox.handle));
        await this.untilReady(sandbox);
        await this.connect(id);
      } catch (error) {
        sandbox.status = "stopped";
        throw error;
      }
      console.log(`[berth] ${id} awake in ${Date.now() - started} ms`);
    });
  }

  private async saveSecret(scope: string, secret: SecretInput) {
    await this.store.setSecret({
      scope,
      name: secret.name,
      mode: secret.mode,
      rules: secret.mode === "outbound" ? secret.rules! : [],
      placeholder: secret.placeholder ?? null,
      value: secret.value,
    });
  }

  private slug(name: string) {
    return (
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 24) || "sandbox"
    );
  }

  private build(id: string, mutation?: Record<string, unknown>): Promise<unknown> {
    const run = (async () => {
      const environment = this.environments.get(id)!;
      const previous = { baseId: environment.baseId, image: environment.image };
      try {
        const base = await this.provision(environment, false, {
          title: environment.name,
          ...mutation,
          projectId: environment.projectId,
        });
        environment.baseId = base.id;
        environment.image = base.image!;
        environment.status = "ready";
        environment.error = null;
        await this.store.saveEnvironment(environment);
        if (previous.baseId && this.sandboxes.has(previous.baseId))
          await this.remove(previous.baseId, { quiet: true }).catch(console.error);
        if (previous.image) await this.driver.forgetImage?.(previous.image.id).catch(console.error);
        console.log(`[berth] environment ${id} ready`);
        return base.result;
      } catch (error) {
        environment.status = "failed";
        environment.error = String(error instanceof Error ? error.message : error).slice(0, 2000);
        await this.store.saveEnvironment(environment);
        console.error(`[berth] environment ${id} failed: ${environment.error}`);
        return undefined;
      }
    })();
    this.builds.set(id, run);
    void run.finally(() => this.builds.delete(id));
    return run;
  }

  private async specFor(environment: EnvironmentRecord) {
    const env: Record<string, string> = { ...environment.vars };
    const rules: Record<string, Record<string, string>> = {};
    for (const secret of await this.store.secretValues([Store.GLOBAL, environment.id])) {
      if (secret.mode === "inside") {
        env[secret.name] = secret.value;
        continue;
      }
      env[secret.name] = secret.placeholder ?? "berth-injected";
      for (const rule of secret.rules)
        (rules[rule.host] ??= {})[rule.header] = renderRule(rule.format, secret.value);
    }
    return { env, rules, allow: environment.allow };
  }

  private async provision(
    environment: EnvironmentRecord,
    session: boolean,
    project: Record<string, unknown>,
  ) {
    const id = `${this.slug(environment.name)}-${session ? "chat" : "env"}-${crypto.randomUUID().slice(0, 6)}`;
    const workspace = `/berth/${id}/workspace`;
    const spec: SandboxSpec = {
      id,
      workspace,
      repo: environment.repo,
      setup: environment.setup,
      ...(await this.specFor(environment)),
      image: session ? environment.image : null,
      capture: !session,
    };
    const created = await this.driver.create(spec);
    const sandbox = this.record({
      id,
      environmentId: environment.id,
      name: session ? `${environment.name} chat` : environment.name,
      handle: created.handle,
      workspace,
      session,
      token: "",
      settingsApplied: 0,
    });
    sandbox.status = "starting";
    this.sandboxes.set(id, sandbox);
    try {
      Object.assign(sandbox, await this.driver.endpoint(created.handle));
      await this.untilHttp(`${sandbox.http}/`, {});
      sandbox.token = await this.driver.issueToken(created.handle);
      await this.untilReady(sandbox);
      await this.save(sandbox);
      await this.connect(id);
      if (!session) this.claims.set(String(project.projectId), id);
      const result = await Effect.runPromise(
        this.live.get(id)!.client["projects.mutate"]({
          type: "project.create",
          commandId: crypto.randomUUID(),
          ...project,
          workspaceRoot: workspace,
        }),
      );
      console.log(`[berth] ${id} created`);
      return {
        id,
        workspace,
        result,
        image: created.image ? { id: created.image, workspace } : null,
      };
    } catch (error) {
      await this.disconnect(id);
      this.sandboxes.delete(id);
      await this.store.deleteSandbox(id).catch(() => undefined);
      await this.driver.delete(created.handle).catch(() => undefined);
      if (created.image) await this.driver.forgetImage?.(created.image).catch(() => undefined);
      throw error;
    }
  }

  private syncSettings(id: string) {
    const next = (this.settingsSync.get(id) ?? Promise.resolve()).then(async () => {
      const sandbox = this.sandboxes.get(id);
      const client = this.live.get(id)?.client;
      if (!sandbox || !client) return;
      while (sandbox.settingsApplied < this.settingsLog.length) {
        const {
          sparseResult: _sparse,
          settingsDefaultsDigest: _digest,
          ...payload
        } = storedSettings.read(this.settingsLog[sandbox.settingsApplied]) as any;
        await Effect.runPromise(client[SETTINGS](payload)).catch((error) =>
          console.error(`[berth] ${id} refused a settings change: ${String(error).slice(0, 200)}`),
        );
        sandbox.settingsApplied++;
      }
      await this.save(sandbox);
    });
    const settled = next.catch(console.error);
    this.settingsSync.set(id, settled);
    return settled;
  }

  private record(entry: {
    id: string;
    environmentId: string;
    name: string;
    handle: string | null;
    workspace: string | null;
    session: boolean;
    token: string;
    settingsApplied: number;
  }): Sandbox {
    return {
      ...entry,
      ws: "",
      http: "",
      status: "starting",
      lastActivity: Date.now(),
      projects: new Map(),
      threads: new Map(),
    };
  }

  private async save(sandbox: Sandbox) {
    if (!sandbox.handle || !sandbox.workspace || !this.sandboxes.has(sandbox.id)) return;
    this.dirty.delete(sandbox.id);
    await this.store.saveSandbox({
      id: sandbox.id,
      environmentId: sandbox.environmentId,
      name: sandbox.name,
      handle: sandbox.handle,
      workspace: sandbox.workspace,
      session: sandbox.session,
      token: sandbox.token,
      settingsApplied: sandbox.settingsApplied,
      projects: [...sandbox.projects.values()].map((project) => storedProject.write(project)),
      threads: [...sandbox.threads.values()].map((known) => ({
        location: known.location,
        thread: storedThread.write(known.thread),
      })),
    });
  }

  private async flush() {
    for (const id of [...this.dirty]) {
      const sandbox = this.sandboxes.get(id);
      if (sandbox) await this.save(sandbox).catch(console.error);
      else this.dirty.delete(id);
    }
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
    if (sandbox.handle) this.dirty.add(sandbox.id);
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
      const environment = this.environments.get(sandbox.environmentId);
      if (sandbox.handle && sandbox.projects.size === 0 && environment?.baseId === sandbox.id) {
        this.publish(item);
        setTimeout(() => void this.deleteEnvironment(environment.id).catch(console.error), 2000);
        return;
      }
    } else if (item.kind === "thread.updated")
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
    const deadline = Date.now() + 90_000;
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
}
