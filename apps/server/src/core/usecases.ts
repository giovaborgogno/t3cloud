import { and, asc, count, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { BerthError, DEFAULT_RESOURCES, FALLBACK_LIMITS, initialResources, sizeProblem, type InputOf } from "@berth/contract";
import type * as Ops from "@berth/contract";
import { createHash, randomBytes } from "node:crypto";
import * as schema from "@berth/db/schema";
import { MISSING_SANDBOX_KEY, type Fleet } from "./fleet.ts";
import { DEFAULT_ENVIRONMENT, projectsOf } from "./projects.ts";
import type { Actor, Services } from "./services.ts";

type In<Op> = InputOf<Op>;

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(prefix: string) {
  return `${prefix}${randomBytes(24).toString("base64url")}`;
}

const folderFromUrl = (url: string) =>
  (url.replace(/\.git$/, "").split("/").at(-1) ?? "repo").replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[._-]+/, "") || "repo";

const normalizeUrl = (url: string) => (url.startsWith("https://") ? url : `https://github.com/${url}.git`);

export class UseCases {
  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
  ) {}

  async provisionOrganization(user: { id: string; name: string; email: string }) {
    const organizationId = crypto.randomUUID();
    const slug = `personal-${user.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24)}-${randomBytes(3).toString("hex")}`;
    await this.svc.db.insert(schema.organization).values({
      id: organizationId,
      name: user.name || user.email,
      slug,
      createdAt: new Date(),
    });
    await this.svc.db.insert(schema.member).values({
      id: crypto.randomUUID(),
      organizationId,
      userId: user.id,
      role: "owner",
      createdAt: new Date(),
    });
    await this.svc.keys.create(organizationId);
    await this.svc.db.insert(schema.environment).values({
      organizationId,
      name: DEFAULT_ENVIRONMENT,
      isDefault: true,
      createdBy: user.id,
    });
    await this.buildPendingEnvironments(organizationId, user.id);
    return organizationId;
  }

  private async buildPendingEnvironments(organizationId: string, userId: string) {
    const environments = await this.svc.db
      .select({ id: schema.environment.id, isDefault: schema.environment.isDefault })
      .from(schema.environment)
      .where(eq(schema.environment.organizationId, organizationId));
    for (const environment of environments) {
      const [built] = await this.svc.db
        .select({ status: schema.build.status, error: schema.build.error })
        .from(schema.build)
        .where(eq(schema.build.environmentId, environment.id))
        .orderBy(desc(schema.build.number))
        .limit(1);
      if (built && !(built.status === "failed" && built.error === MISSING_SANDBOX_KEY)) continue;
      if (!built && environment.isDefault) {
        const limits = await this.sandboxLimits(organizationId);
        if (limits) {
          await this.svc.db.update(schema.environment).set({ resources: initialResources(limits) }).where(and(
            eq(schema.environment.organizationId, organizationId),
            eq(schema.environment.id, environment.id),
            eq(schema.environment.createdAt, schema.environment.updatedAt),
            eq(schema.environment.resources, DEFAULT_RESOURCES),
          ));
        }
      }
      await this.fleet.startBuild(organizationId, environment.id, userId).catch((error) => {
        if (!(error instanceof BerthError && error.code === "sandbox_account_missing")) throw error;
      });
    }
  }

  private async environmentRow(actor: Actor, idOrName: string) {
    const [row] = await this.svc.db
      .select()
      .from(schema.environment)
      .where(and(eq(schema.environment.organizationId, actor.organizationId), eq(schema.environment.id, idOrName)));
    if (row) return row;
    const [byName] = await this.svc.db
      .select()
      .from(schema.environment)
      .where(and(
        eq(schema.environment.organizationId, actor.organizationId),
        idOrName === DEFAULT_ENVIRONMENT ? eq(schema.environment.isDefault, true) : eq(schema.environment.name, idOrName),
      ));
    if (!byName) throw new BerthError("not_found", `No environment "${idOrName}".`);
    return byName;
  }

  async account(actor: Actor) {
    const [user] = await this.svc.db.select().from(schema.user).where(eq(schema.user.id, actor.userId));
    const [organization] = await this.svc.db
      .select()
      .from(schema.organization)
      .where(eq(schema.organization.id, actor.organizationId));
    const [sandboxAccount] = await this.svc.db
      .select({ id: schema.sandboxAccount.organizationId })
      .from(schema.sandboxAccount)
      .where(eq(schema.sandboxAccount.organizationId, actor.organizationId));
    const fromDeployment =
      !sandboxAccount &&
      (this.svc.config.sandboxProvider === "local" ||
        (this.svc.config.signup === "closed" && Boolean(this.svc.config.deploymentE2bKey)));
    return {
      user: { id: user!.id, email: user!.email, name: user!.name },
      organization: { id: organization!.id, name: organization!.name },
      sandboxAccount: {
        provider: "e2b" as const,
        configured: Boolean(sandboxAccount) || fromDeployment,
        fromDeployment,
        limits: await this.sandboxLimits(actor.organizationId),
      },
    };
  }

  private async sandboxLimits(organizationId: string) {
    return this.fleet.sandboxLimits(organizationId).catch((error) => {
      console.error("[berth] could not read the E2B team's limits", error);
      return null;
    });
  }

  private async checkSize(organizationId: string, resources: { cpus: number; memoryGb: number; diskGb: number } | undefined) {
    if (!resources) return;
    const refusal = sizeProblem((await this.sandboxLimits(organizationId)) ?? FALLBACK_LIMITS, resources);
    if (refusal) throw new BerthError("invalid_input", refusal);
  }

  async setSandboxKey(actor: Actor, input: In<typeof Ops.accountSetSandboxKey>) {
    if (this.svc.config.sandboxProvider === "e2b") {
      const valid = await this.svc.provider
        .list({ provider: "e2b", apiKey: input.apiKey })
        .then(() => true)
        .catch(() => false);
      if (!valid) throw new BerthError("invalid_input", "E2B refused that API key.");
    }
    const cipher = await this.svc.keys.cipher(actor.organizationId);
    const apiKey = cipher.seal(input.apiKey, "sandbox-account");
    await this.svc.db
      .insert(schema.sandboxAccount)
      .values({ organizationId: actor.organizationId, apiKey })
      .onConflictDoUpdate({ target: schema.sandboxAccount.organizationId, set: { apiKey, updatedAt: new Date() } });
    await this.buildPendingEnvironments(actor.organizationId, actor.userId);
    return { ok: true as const };
  }

  async credentialsList(actor: Actor) {
    const rows = await this.svc.db
      .select({ name: schema.credential.name, updatedAt: schema.credential.updatedAt })
      .from(schema.credential)
      .where(eq(schema.credential.organizationId, actor.organizationId))
      .orderBy(asc(schema.credential.name));
    return rows.map((row) => ({ name: row.name, updatedAt: row.updatedAt.toISOString() }));
  }

  async credentialsSet(actor: Actor, input: In<typeof Ops.credentialsSet>) {
    const cipher = await this.svc.keys.cipher(actor.organizationId);
    const value = cipher.seal(input.value, `credential:${input.name}`);
    const [row] = await this.svc.db
      .insert(schema.credential)
      .values({ organizationId: actor.organizationId, name: input.name, value })
      .onConflictDoUpdate({
        target: [schema.credential.organizationId, schema.credential.name],
        set: { value, updatedAt: new Date() },
      })
      .returning();
    return { name: row!.name, updatedAt: row!.updatedAt.toISOString() };
  }

  async credentialsDelete(actor: Actor, input: In<typeof Ops.credentialsDelete>) {
    await this.svc.db
      .delete(schema.credential)
      .where(and(eq(schema.credential.organizationId, actor.organizationId), eq(schema.credential.name, input.name)));
    return { ok: true as const };
  }

  private buildSummary(build: typeof schema.build.$inferSelect | undefined | null) {
    if (!build) return null;
    return {
      id: build.id,
      number: build.number,
      status: build.status,
      error: build.error,
      createdAt: build.createdAt.toISOString(),
      finishedAt: iso(build.finishedAt),
    };
  }

  private async summaries(actor: Actor, environments: (typeof schema.environment.$inferSelect)[]) {
    if (!environments.length) return [];
    const ids = environments.map((environment) => environment.id);
    const repositories = await this.svc.db
      .select()
      .from(schema.environmentRepository)
      .where(inArray(schema.environmentRepository.environmentId, ids))
      .orderBy(asc(schema.environmentRepository.position));
    const builds = await this.svc.db
      .select()
      .from(schema.build)
      .where(inArray(schema.build.environmentId, ids))
      .orderBy(desc(schema.build.number));
    const threads = await this.svc.db
      .select({ environmentId: schema.thread.environmentId, state: schema.sandbox.state })
      .from(schema.thread)
      .leftJoin(schema.sandbox, eq(schema.sandbox.threadId, schema.thread.id))
      .where(and(eq(schema.thread.organizationId, actor.organizationId), inArray(schema.thread.environmentId, ids)));
    return environments.map((environment) => ({
      environment,
      repositories: repositories
        .filter((repository) => repository.environmentId === environment.id)
        .map((repository) => ({ id: repository.id, url: repository.url, ref: repository.ref, folder: repository.folder })),
      build: builds.find((build) => build.environmentId === environment.id) ?? null,
      readyBuild: builds.find((build) => build.environmentId === environment.id && build.status === "ready") ?? null,
      threads: threads.filter((thread) => thread.environmentId === environment.id).length,
      awake: threads.filter((thread) => thread.environmentId === environment.id && thread.state === "awake").length,
    }));
  }

  async environmentsList(actor: Actor) {
    const rows = await this.svc.db
      .select()
      .from(schema.environment)
      .where(eq(schema.environment.organizationId, actor.organizationId))
      .orderBy(asc(schema.environment.createdAt));
    return (await this.summaries(actor, rows)).map((summary) => ({
      id: summary.environment.id,
      name: summary.environment.name,
      isDefault: summary.environment.isDefault,
      repositories: summary.repositories,
      build: this.buildSummary(summary.build),
      threads: summary.threads,
      awake: summary.awake,
      createdAt: summary.environment.createdAt.toISOString(),
    }));
  }

  async environmentsGet(actor: Actor, input: { id: string }) {
    const environment = await this.environmentRow(actor, input.id);
    const [summary] = await this.summaries(actor, [environment]);
    const variables = await this.svc.db
      .select()
      .from(schema.environmentVariable)
      .where(eq(schema.environmentVariable.environmentId, environment.id))
      .orderBy(asc(schema.environmentVariable.name));
    return {
      id: environment.id,
      name: environment.name,
      isDefault: environment.isDefault,
      repositories: summary!.repositories,
      build: this.buildSummary(summary!.build),
      readyBuild: this.buildSummary(summary!.readyBuild),
      threads: summary!.threads,
      awake: summary!.awake,
      createdAt: environment.createdAt.toISOString(),
      setupScript: environment.setupScript,
      network: { ...environment.network, hosts: [...environment.network.hosts] },
      providers: environment.providers.enabled.filter((provider): provider is "claudeAgent" | "codex" | "opencode" =>
        ["claudeAgent", "codex", "opencode"].includes(provider),
      ),
      variables: variables.map((variable) => ({
        name: variable.name,
        value: variable.secret ? null : variable.value,
        secret: variable.secret,
      })),
      idleMinutes: Math.round(environment.idleMs / 60_000),
      resources: { ...environment.resources },
    };
  }

  private checkRepositories(repositories: readonly { url: string; ref?: string | null; folder?: string }[]) {
    const out = repositories.map((repository) => ({
      url: normalizeUrl(repository.url),
      ref: repository.ref ?? null,
      folder: repository.folder ?? folderFromUrl(repository.url),
    }));
    const folders = new Set<string>();
    for (const repository of out) {
      if (folders.has(repository.folder))
        throw new BerthError("invalid_input", `Two repositories use the folder "${repository.folder}". Give one another folder.`);
      folders.add(repository.folder);
    }
    return out;
  }

  private checkVariables(variables: readonly { name: string; value?: string; secret: boolean }[], requireValues = false) {
    const names = new Set<string>();
    for (const variable of variables) {
      if (requireValues && variable.value === undefined) throw new BerthError("invalid_input", `${variable.name} needs a value.`);
      if (names.has(variable.name)) throw new BerthError("invalid_input", `The variable ${variable.name} appears twice.`);
      names.add(variable.name);
      if (variable.name.startsWith("BERTH")) throw new BerthError("invalid_input", "Variable names starting with BERTH are reserved.");
    }
  }

  private async writeVariables(
    environmentId: string,
    organizationId: string,
    variables: readonly { name: string; value?: string; secret: boolean }[],
  ) {
    const cipher = await this.svc.keys.cipher(organizationId);
    const existing = await this.svc.db
      .select()
      .from(schema.environmentVariable)
      .where(eq(schema.environmentVariable.environmentId, environmentId));
    const byName = new Map(existing.map((variable) => [variable.name, variable]));
    const rows = variables.map((variable) => {
      const stored = byName.get(variable.name);
      let value: string;
      if (variable.value !== undefined) value = variable.value;
      else if (stored && stored.secret === variable.secret)
        return { environmentId, name: variable.name, value: stored.value, secret: stored.secret };
      else if (stored && stored.secret && !variable.secret)
        throw new BerthError("invalid_input", `${variable.name} was a secret. Give its value to make it a plain variable.`);
      else if (stored && !stored.secret && variable.secret) value = stored.value;
      else throw new BerthError("invalid_input", `${variable.name} needs a value.`);
      return {
        environmentId,
        name: variable.name,
        value: variable.secret ? cipher.seal(value, `variable:${environmentId}:${variable.name}`) : value,
        secret: variable.secret,
      };
    });
    await this.svc.db.delete(schema.environmentVariable).where(eq(schema.environmentVariable.environmentId, environmentId));
    if (rows.length) await this.svc.db.insert(schema.environmentVariable).values(rows);
  }

  private async writeRepositories(environmentId: string, repositories: ReturnType<UseCases["checkRepositories"]>) {
    const existing = await this.svc.db
      .select()
      .from(schema.environmentRepository)
      .where(eq(schema.environmentRepository.environmentId, environmentId));
    const keep = new Map(existing.map((repository) => [`${repository.url}\n${repository.folder}`, repository.id]));
    await this.svc.db.delete(schema.environmentRepository).where(eq(schema.environmentRepository.environmentId, environmentId));
    if (repositories.length)
      await this.svc.db.insert(schema.environmentRepository).values(
        repositories.map((repository, position) => ({
          id: keep.get(`${repository.url}\n${repository.folder}`) ?? crypto.randomUUID(),
          environmentId,
          position,
          url: repository.url,
          ref: repository.ref,
          folder: repository.folder,
        })),
      );
    return existing.filter((repository) => !repositories.some((next) => keep.get(`${next.url}\n${next.folder}`) === repository.id));
  }

  async environmentsCreate(actor: Actor, input: In<typeof Ops.environmentsCreate>) {
    if (input.name === DEFAULT_ENVIRONMENT) throw new BerthError("conflict", "The name default is reserved for the initial environment.");
    const repositories = this.checkRepositories(input.repositories ?? []);
    this.checkVariables(input.variables ?? [], true);
    await this.checkSize(actor.organizationId, input.resources);
    const [taken] = await this.svc.db
      .select({ id: schema.environment.id })
      .from(schema.environment)
      .where(and(eq(schema.environment.organizationId, actor.organizationId), eq(schema.environment.name, input.name)));
    if (taken) throw new BerthError("conflict", `An environment named "${input.name}" already exists.`);
    const [environment] = await this.svc.db
      .insert(schema.environment)
      .values({
        organizationId: actor.organizationId,
        name: input.name,
        setupScript: input.setupScript ?? "",
        ...(input.network ? { network: { ...input.network, hosts: [...input.network.hosts] } } : {}),
        ...(input.providers ? { providers: { enabled: [...new Set(input.providers)] } } : {}),
        ...(input.idleMinutes ? { idleMs: input.idleMinutes * 60_000 } : {}),
        resources: input.resources ?? initialResources(await this.sandboxLimits(actor.organizationId)),
        createdBy: actor.userId,
      })
      .returning();
    await this.writeRepositories(environment!.id, repositories);
    await this.writeVariables(environment!.id, actor.organizationId, input.variables ?? []);
    for (const project of await projectsOf(this.svc, actor.organizationId, environment!.id))
      this.fleet.shells.publish(actor.organizationId, { kind: "project.updated", project });
    await this.fleet.startBuild(actor.organizationId, environment!.id, actor.userId).catch((error) => {
      if (!(error instanceof BerthError && error.code === "sandbox_account_missing")) throw error;
    });
    return this.environmentsGet(actor, { id: environment!.id });
  }

  async environmentsUpdate(actor: Actor, input: In<typeof Ops.environmentsUpdate>) {
    const environment = await this.environmentRow(actor, input.id);
    await this.checkSize(actor.organizationId, input.resources);
    if (input.name && input.name !== environment.name) {
      if (input.name === DEFAULT_ENVIRONMENT && !environment.isDefault)
        throw new BerthError("conflict", "The name default is reserved for the initial environment.");
      const [taken] = await this.svc.db
        .select({ id: schema.environment.id })
        .from(schema.environment)
        .where(and(eq(schema.environment.organizationId, actor.organizationId), eq(schema.environment.name, input.name)));
      if (taken) throw new BerthError("conflict", `An environment named "${input.name}" already exists.`);
    }
    if (input.variables) this.checkVariables(input.variables);
    const repositories = input.repositories ? this.checkRepositories(input.repositories) : null;
    await this.svc.db
      .update(schema.environment)
      .set({
        ...(input.name ? { name: input.name } : {}),
        ...(input.setupScript !== undefined ? { setupScript: input.setupScript } : {}),
        ...(input.network ? { network: { ...input.network, hosts: [...input.network.hosts] } } : {}),
        ...(input.providers ? { providers: { enabled: [...new Set(input.providers)] } } : {}),
        ...(input.idleMinutes ? { idleMs: input.idleMinutes * 60_000 } : {}),
        ...(input.resources ? { resources: { ...input.resources } } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.environment.id, environment.id));
    if (repositories) {
      const removed = await this.writeRepositories(environment.id, repositories);
      for (const repository of removed)
        this.fleet.shells.publish(actor.organizationId, { kind: "project.removed", projectId: repository.id });
      if (repositories.length > 0 && !removed.length) {
        const [hadNone] = await this.svc.db
          .select({ id: schema.environmentRepository.id })
          .from(schema.environmentRepository)
          .where(eq(schema.environmentRepository.environmentId, environment.id));
        if (hadNone) this.fleet.shells.publish(actor.organizationId, { kind: "project.removed", projectId: environment.id });
      }
    }
    if (input.variables) await this.writeVariables(environment.id, actor.organizationId, input.variables);
    for (const project of await projectsOf(this.svc, actor.organizationId, environment.id))
      this.fleet.shells.publish(actor.organizationId, { kind: "project.updated", project });
    const changesBuild =
      repositories !== null ||
      input.setupScript !== undefined ||
      input.network !== undefined ||
      input.providers !== undefined ||
      input.resources !== undefined ||
      input.variables !== undefined;
    if (changesBuild)
      await this.fleet.startBuild(actor.organizationId, environment.id, actor.userId).catch((error) => {
        if (!(error instanceof BerthError && error.code === "sandbox_account_missing")) throw error;
      });
    return this.environmentsGet(actor, { id: environment.id });
  }

  async environmentsDelete(actor: Actor, input: { id: string }) {
    const environment = await this.environmentRow(actor, input.id);
    if (environment.isDefault) throw new BerthError("conflict", "The default environment cannot be deleted.");
    const projects = await projectsOf(this.svc, actor.organizationId, environment.id);
    await this.fleet.deleteEnvironmentResources(environment.id);
    await this.svc.db.delete(schema.environment).where(eq(schema.environment.id, environment.id));
    for (const project of projects)
      this.fleet.shells.publish(actor.organizationId, { kind: "project.removed", projectId: String(project.id) });
    return { ok: true as const };
  }

  private async buildRow(actor: Actor, id: string) {
    const [row] = await this.svc.db
      .select()
      .from(schema.build)
      .where(and(eq(schema.build.id, id), eq(schema.build.organizationId, actor.organizationId)));
    if (!row) throw new BerthError("not_found", "No such build.");
    return row;
  }

  private buildOut(build: typeof schema.build.$inferSelect) {
    const manifest = build.manifest as { providers?: { instanceId?: string }[] } | null;
    return {
      ...this.buildSummary(build)!,
      environmentId: build.environmentId,
      startedAt: iso(build.startedAt),
      t3Version: build.t3Version,
      providers: (manifest?.providers ?? []).map((provider) => String(provider.instanceId)),
    };
  }

  async buildsList(actor: Actor, input: { environmentId: string }) {
    const environment = await this.environmentRow(actor, input.environmentId);
    const rows = await this.svc.db
      .select()
      .from(schema.build)
      .where(eq(schema.build.environmentId, environment.id))
      .orderBy(desc(schema.build.number))
      .limit(50);
    return rows.map((row) => this.buildSummary(row)!);
  }

  async buildsGet(actor: Actor, input: { id: string }) {
    return this.buildOut(await this.buildRow(actor, input.id));
  }

  async buildsLogs(actor: Actor, input: { id: string; after?: number }) {
    const build = await this.buildRow(actor, input.id);
    const after = input.after ?? 0;
    const lines = await this.svc.db
      .select()
      .from(schema.buildLog)
      .where(and(eq(schema.buildLog.buildId, build.id), gt(schema.buildLog.sequence, after)))
      .orderBy(asc(schema.buildLog.sequence))
      .limit(1000);
    return {
      lines: lines.map((line) => ({ sequence: line.sequence, text: line.text, at: line.at.toISOString() })),
      cursor: lines.at(-1)?.sequence ?? after,
      done: build.status !== "queued" && build.status !== "running",
    };
  }

  async buildsStart(actor: Actor, input: { environmentId: string }) {
    const environment = await this.environmentRow(actor, input.environmentId);
    return this.buildOut(await this.fleet.startBuild(actor.organizationId, environment.id, actor.userId));
  }

  async connectionsCreate(actor: Actor) {
    const code = newToken("").replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    await this.svc.db.insert(schema.pairingToken).values({
      organizationId: actor.organizationId,
      userId: actor.userId,
      tokenHash: hashToken(code),
      expiresAt,
    });
    const host = this.svc.config.publicUrl;
    return {
      pairingUrl: `${host}/pair#token=${code}`,
      hostedUrl: `https://app.t3.codes/pair?host=${encodeURIComponent(host)}&label=berth#token=${code}`,
      host,
      code,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async connectionsList(actor: Actor) {
    const rows = await this.svc.db
      .select()
      .from(schema.connection)
      .where(
        and(
          eq(schema.connection.organizationId, actor.organizationId),
          eq(schema.connection.userId, actor.userId),
          isNull(schema.connection.revokedAt),
          gt(schema.connection.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(schema.connection.createdAt));
    return rows.map((row) => ({
      id: row.id,
      clientLabel: row.clientLabel,
      clientDeviceType: row.clientDeviceType,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: iso(row.lastSeenAt),
      expiresAt: row.expiresAt.toISOString(),
    }));
  }

  onConnectionRevoked: (connectionId: string) => void = () => {};

  async connectionsRevoke(actor: Actor, input: { id: string }) {
    const updated = await this.svc.db
      .update(schema.connection)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(schema.connection.id, input.id),
          eq(schema.connection.organizationId, actor.organizationId),
          eq(schema.connection.userId, actor.userId),
        ),
      )
      .returning();
    if (!updated.length) throw new BerthError("not_found", "No such connection.");
    this.onConnectionRevoked(input.id);
    return { ok: true as const };
  }

  private async threadRows(actor: Actor, where: { environmentId?: string; id?: string }) {
    const rows = await this.svc.db
      .select({
        thread: schema.thread,
        environmentName: schema.environment.name,
        buildNumber: schema.build.number,
        sandbox: schema.sandbox,
      })
      .from(schema.thread)
      .innerJoin(schema.environment, eq(schema.environment.id, schema.thread.environmentId))
      .leftJoin(schema.build, eq(schema.build.id, schema.thread.buildId))
      .leftJoin(schema.sandbox, eq(schema.sandbox.threadId, schema.thread.id))
      .where(
        and(
          eq(schema.thread.organizationId, actor.organizationId),
          eq(schema.thread.ownerUserId, actor.userId),
          ...(where.environmentId ? [eq(schema.thread.environmentId, where.environmentId)] : []),
          ...(where.id ? [eq(schema.thread.id, where.id)] : []),
        ),
      )
      .orderBy(desc(schema.thread.lastActiveAt));
    const cipher = await this.svc.keys.cipher(actor.organizationId);
    return rows.map((row) => ({
      id: row.thread.id,
      title: row.thread.title ? cipher.open(row.thread.title, `thread-title:${row.thread.id}`) : null,
      environmentId: row.thread.environmentId,
      environmentName: row.environmentName,
      projectId: row.thread.projectId,
      buildNumber: row.buildNumber ?? null,
      archived: row.thread.archived,
      sandbox: row.sandbox
        ? {
            state: row.sandbox.state,
            lastError: row.sandbox.lastError,
            lastActivityAt: row.sandbox.lastActivityAt.toISOString(),
            lastWakeAt: iso(row.sandbox.lastWakeAt),
          }
        : null,
      createdAt: row.thread.createdAt.toISOString(),
      lastActiveAt: row.thread.lastActiveAt.toISOString(),
    }));
  }

  async threadsList(actor: Actor, input: { environmentId?: string }) {
    const environmentId = input.environmentId ? (await this.environmentRow(actor, input.environmentId)).id : undefined;
    return this.threadRows(actor, { environmentId });
  }

  async threadsGet(actor: Actor, input: { id: string }) {
    const [row] = await this.threadRows(actor, { id: input.id });
    if (!row) throw new BerthError("not_found", "No such thread.");
    return row;
  }

  async threadsSleep(actor: Actor, input: { id: string }) {
    await this.threadsGet(actor, input);
    await this.fleet.sleep(input.id);
    return this.threadsGet(actor, input);
  }

  async threadsWake(actor: Actor, input: { id: string }) {
    await this.threadsGet(actor, input);
    await this.fleet.wake(input.id);
    return this.threadsGet(actor, input);
  }

  async providersList(actor: Actor) {
    return this.fleet.providers.list(actor);
  }

  async providersAuth(actor: Actor, input: In<typeof Ops.providersAuth>) {
    return this.fleet.providers.auth(actor, input);
  }

  async threadsDelete(actor: Actor, input: { id: string }) {
    await this.threadsGet(actor, input);
    await this.fleet.deleteThread(input.id);
    return { ok: true as const };
  }

  async githubStatus(actor: Actor) {
    return this.fleet.github.status(actor);
  }

  async githubAuth(actor: Actor, input: In<typeof Ops.githubAuth>) {
    const result = await this.fleet.github.auth(actor, input);
    if (input.action === "disconnect" || (input.action === "complete" && !result.url)) await this.fleet.refreshGitHub(actor);
    return result;
  }

  async repositoriesAvailable(actor: Actor, input: { query?: string }) {
    const connected = await this.fleet.github.available(actor);
    if (connected) return connected.filter((repo) => repo.fullName.toLowerCase().includes(input.query?.toLowerCase() ?? ""));
    const [credential] = await this.svc.db
      .select()
      .from(schema.credential)
      .where(and(eq(schema.credential.organizationId, actor.organizationId), eq(schema.credential.name, "GITHUB_TOKEN")));
    if (!credential) return [];
    const cipher = await this.svc.keys.cipher(actor.organizationId);
    const token = cipher.open(credential.value, "credential:GITHUB_TOKEN");
    const response = await fetch("https://api.github.com/user/repos?per_page=100&sort=pushed", {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "berth" },
    });
    if (!response.ok) throw new BerthError("provider_error", `GitHub answered ${response.status} for GITHUB_TOKEN.`);
    const repositories = (await response.json()) as Array<{
      full_name: string;
      clone_url: string;
      private: boolean;
      default_branch: string;
    }>;
    const query = input.query?.toLowerCase() ?? "";
    return repositories
      .filter((repository) => repository.full_name.toLowerCase().includes(query))
      .map((repository) => ({
        fullName: repository.full_name,
        url: repository.clone_url,
        private: repository.private,
        defaultBranch: repository.default_branch,
      }));
  }

  async countOrganizations() {
    const [row] = await this.svc.db.select({ total: count() }).from(schema.organization);
    return row?.total ?? 0;
  }
}
