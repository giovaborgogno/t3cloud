import { and, asc, count, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  T3CloudError,
  DEFAULT_RESOURCES,
  folderFromUrl,
  hostedPairingUrl,
  initialResources,
  movedSize,
  networkProblem,
  normalizeRepositoryUrl,
  ProviderKinds,
  SANDBOX_PROVIDER_IDS,
  SANDBOX_PROVIDERS,
  sizeProblem,
  systemProblem,
  type InputOf,
  type SandboxProviderId,
  type SandboxSystem,
} from "@t3cloud/contract";
import type * as Ops from "@t3cloud/contract";
import { createHash, randomBytes } from "node:crypto";
import * as schema from "@t3cloud/db/schema";
import { SandboxError, type SandboxErrorCode } from "../sandbox/sdk/errors.ts";
import { purpose } from "../vault/vault.ts";
import { failedForMissingKey, type Fleet } from "./fleet.ts";
import { DEFAULT_ENVIRONMENT, projectsOf, publishProjects } from "./projects.ts";
import type { Actor, Services } from "./services.ts";
import { currentMonth, figuresOf, type UsedHours } from "./usage.ts";

type In<Op> = InputOf<Op>;

const UNANSWERED: ReadonlySet<SandboxErrorCode> = new Set(["timeout", "unavailable", "aborted", "quota"]);

const TOP_THREADS = 20;

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(prefix: string) {
  return `${prefix}${randomBytes(24).toString("base64url")}`;
}

type ProviderKind = (typeof ProviderKinds)[number];

const isProviderKind = (provider: string): provider is ProviderKind => (ProviderKinds as readonly string[]).includes(provider);

const takesNoKey = (provider: SandboxProviderId) =>
  new T3CloudError("invalid_input", `${SANDBOX_PROVIDERS[provider].name} takes no key. The person who runs this t3cloud turns it on.`);

type EnvironmentInput = {
  readonly network?: { readonly mode: "full" | "limited"; readonly packageManagers: boolean; readonly hosts: readonly string[] };
  readonly providers?: readonly ProviderKind[];
  readonly idleMinutes?: number;
  readonly system?: SandboxSystem;
  readonly sandboxProvider?: SandboxProviderId | null;
};

const environmentColumns = (input: EnvironmentInput) => ({
  ...(input.network ? { network: { ...input.network, hosts: [...input.network.hosts] } } : {}),
  ...(input.providers ? { providers: { enabled: [...new Set(input.providers)] } } : {}),
  ...(input.system ? { system: input.system } : {}),
  ...(input.idleMinutes ? { idleMs: input.idleMinutes * 60_000 } : {}),
  ...(input.sandboxProvider !== undefined ? { sandboxProvider: input.sandboxProvider } : {}),
});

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

  async buildAfterRestart() {
    const organizations = await this.svc.db.selectDistinct({ id: schema.build.organizationId }).from(schema.build);
    for (const { id } of organizations)
      await this.buildPendingEnvironments(id).catch((error) => console.error("[t3cloud] could not check an organization's builds after a restart", error));
  }

  private async buildPendingEnvironments(organizationId: string, userId: string | null = null) {
    const environments = await this.svc.db
      .select({ id: schema.environment.id, isDefault: schema.environment.isDefault, chosen: schema.environment.sandboxProvider })
      .from(schema.environment)
      .where(eq(schema.environment.organizationId, organizationId));
    const latest = environments.length ? await this.latestBuilds(environments.map(({ id }) => id), false) : [];
    for (const environment of environments) {
      const host = await this.hostOf(organizationId, environment.chosen);
      if (!host) continue;
      const built = latest.find((build) => build.environmentId === environment.id);
      if (built && built.host === host && !(built.status === "failed" && failedForMissingKey(built.error))) continue;
      if (!built && environment.isDefault) {
        const { limits, provider } = await this.sandboxOffer(organizationId, environment.chosen);
        if (limits) {
          await this.svc.db.update(schema.environment).set({ resources: initialResources(limits, provider) }).where(and(
            eq(schema.environment.organizationId, organizationId),
            eq(schema.environment.id, environment.id),
            eq(schema.environment.createdAt, schema.environment.updatedAt),
            eq(schema.environment.resources, DEFAULT_RESOURCES),
          ));
        }
      }
      await this.fleet.startBuildIfPossible(organizationId, environment.id, userId ?? built?.startedBy ?? null);
    }
  }

  private hostOf(organizationId: string, chosen: SandboxProviderId | null) {
    return this.fleet.account(organizationId, chosen).then(({ provider }) => provider, (error: unknown) => {
      if (error instanceof T3CloudError && error.code === "sandbox_account_missing") return null;
      throw error;
    });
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
    if (!byName) throw new T3CloudError("not_found", `No environment "${idOrName}".`);
    return byName;
  }

  private async sandboxOffer(organizationId: string, chosen: SandboxProviderId | null = null) {
    const [limits, { active, source }] = await Promise.all([
      this.fleet.sandboxLimits(organizationId, chosen), this.fleet.sandboxAccounts(organizationId),
    ]);
    const { sandboxProvider } = this.svc.config;
    return { limits, source, provider: chosen ?? active ?? (sandboxProvider === "local" ? "e2b" : sandboxProvider) };
  }

  async account(actor: Actor) {
    const [[user], [organization], { provider, source, limits }] = await Promise.all([
      this.svc.db.select().from(schema.user).where(eq(schema.user.id, actor.userId)),
      this.svc.db.select().from(schema.organization).where(eq(schema.organization.id, actor.organizationId)),
      this.sandboxOffer(actor.organizationId),
    ]);
    return {
      user: { id: user!.id, email: user!.email, name: user!.name },
      organization: { id: organization!.id, name: organization!.name },
      sandboxAccount: {
        provider,
        configured: source !== null,
        fromDeployment: source === "deployment",
        limits,
      },
    };
  }

  private async checkSize(
    organizationId: string, chosen: SandboxProviderId | null, resources: { cpus: number; memoryGb: number; diskGb: number } | undefined,
  ) {
    if (!resources) return;
    const { limits, provider } = await this.sandboxOffer(organizationId, chosen);
    const refusal = sizeProblem(limits ?? SANDBOX_PROVIDERS[provider].limits, resources, provider);
    if (refusal) throw new T3CloudError("invalid_input", refusal);
  }

  private async checkSupport(
    organizationId: string, chosen: SandboxProviderId | null, { network, system }: Pick<EnvironmentInput, "network" | "system">,
  ) {
    if (!network && !system) return;
    const provider = chosen ?? (await this.fleet.sandboxAccounts(organizationId)).active;
    if (!provider) return;
    const refusal = (network && networkProblem(provider, network)) ?? (system && systemProblem(provider, system));
    if (refusal) throw new T3CloudError("invalid_input", refusal);
  }

  private async checkConfigured(organizationId: string, provider: SandboxProviderId) {
    const { configured } = await this.fleet.sandboxAccounts(organizationId);
    if (configured.has(provider)) return;
    if (!SANDBOX_PROVIDERS[provider].credentials.length) throw takesNoKey(provider);
    throw new T3CloudError("precondition_failed", `Set a ${SANDBOX_PROVIDERS[provider].name} API key first.`);
  }

  private async initialResources(organizationId: string, chosen: SandboxProviderId | null) {
    const { limits, provider } = await this.sandboxOffer(organizationId, chosen);
    return initialResources(limits, provider);
  }

  private async movedResources(organizationId: string, environment: typeof schema.environment.$inferSelect, chosen: SandboxProviderId | null) {
    const [from, to] = await Promise.all([
      this.sandboxOffer(organizationId, environment.sandboxProvider), this.sandboxOffer(organizationId, chosen),
    ]);
    return movedSize(from, to, environment.resources);
  }

  async sandboxProviders(actor: Actor) {
    const { active, configured } = await this.fleet.sandboxAccounts(actor.organizationId);
    const limitsOf = new Map(await Promise.all([...configured].map(async (id) => [id, await this.fleet.sandboxLimits(actor.organizationId, id)] as const)));
    return SANDBOX_PROVIDER_IDS
      .filter((id) => !SANDBOX_PROVIDERS[id].operatorOnly || this.svc.config.sandboxProvider === id)
      .map((id) => {
        const { name, website, keyUrl, credentials, tested, limits, sizes, systems, network, preview, sleep, notes } = SANDBOX_PROVIDERS[id];
        return {
          id, name, website, keyUrl, tested, sizes, systems, network, preview, sleep, notes,
          credentials: credentials.map((field) => ({ name: field.name, label: field.label })),
          configured: configured.has(id),
          active: active === id,
          limits: limitsOf.get(id) ?? null,
          largest: limits,
        };
      });
  }

  private sandboxCredentials(input: In<typeof Ops.accountSetSandboxKey>) {
    const provider = input.provider ?? "e2b";
    const { name, credentials } = SANDBOX_PROVIDERS[provider];
    if (!credentials.length) throw takesNoKey(provider);
    return {
      provider,
      name,
      credentials: Object.fromEntries(credentials.map((field) => {
        const value = input[field.name]?.trim();
        if (!value) throw new T3CloudError("invalid_input", `${name} also needs ${field.name} (${field.label}).`);
        return [field.name, value];
      })),
    };
  }

  async setSandboxKey(actor: Actor, input: In<typeof Ops.accountSetSandboxKey>) {
    const { provider, name, credentials } = this.sandboxCredentials(input);
    if (this.svc.config.sandboxProvider !== "local") {
      await this.svc.provider.list({ provider, credentials }).catch((error: unknown) => {
        const unanswered = error instanceof SandboxError && UNANSWERED.has(error.code);
        throw new T3CloudError("invalid_input", unanswered
          ? `${name} did not answer, so t3cloud could not check that API key. Try again in a moment.`
          : `${name} refused that API key.`);
      });
    }
    const cipher = await this.svc.keys.cipher(actor.organizationId);
    const sealed = cipher.seal(JSON.stringify(credentials), purpose.sandboxAccount);
    await this.useSandboxAccount(actor, provider, { sealed, makeDefault: input.makeDefault ?? true });
    return { ok: true as const };
  }

  async useSandboxProvider(actor: Actor, input: In<typeof Ops.accountUseSandboxProvider>) {
    await this.checkConfigured(actor.organizationId, input.provider);
    await this.useSandboxAccount(actor, input.provider, { makeDefault: true });
    return { ok: true as const };
  }

  private async useSandboxAccount(actor: Actor, provider: SandboxProviderId, { sealed, makeDefault }: { sealed?: string; makeDefault: boolean }) {
    const { organizationId, userId } = actor;
    const { sandboxAccount } = schema;
    const replaced = sealed ? await this.fleet.currentFingerprint(organizationId, provider) : null;
    await this.svc.db.transaction(async (tx) => {
      await tx.select({ id: schema.organization.id }).from(schema.organization).where(eq(schema.organization.id, organizationId)).for("no key update");
      if (replaced)
        for (const table of [schema.sandbox, schema.build])
          await tx.update(table).set({ accountFingerprint: replaced }).where(and(
            eq(table.organizationId, organizationId), eq(table.sandboxProvider, provider), isNull(table.accountFingerprint),
          ));
      const [chosen] = await tx.select({ provider: sandboxAccount.provider }).from(sandboxAccount)
        .where(and(eq(sandboxAccount.organizationId, organizationId), sandboxAccount.active));
      const current = chosen?.provider ?? this.fleet.deploymentProvider();
      const active = makeDefault || !current || current === provider;
      if (active) await tx.update(sandboxAccount).set({ active: false }).where(eq(sandboxAccount.organizationId, organizationId));
      if (sealed)
        await tx.insert(sandboxAccount).values({ organizationId, provider, credentials: sealed, active }).onConflictDoUpdate({
          target: [sandboxAccount.organizationId, sandboxAccount.provider],
          set: { credentials: sealed, active, updatedAt: new Date() },
        });
      else
        await tx.update(sandboxAccount).set({ active: true }).where(and(
          eq(sandboxAccount.organizationId, organizationId), eq(sandboxAccount.provider, provider),
        ));
    });
    await this.buildPendingEnvironments(organizationId, userId);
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
    const value = cipher.seal(input.value, purpose.credential(input.name));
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

  private buildSummary(build: Pick<typeof schema.build.$inferSelect, "id" | "number" | "status" | "error" | "createdAt" | "finishedAt"> | undefined | null) {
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

  private latestBuilds(ids: string[], ready: boolean) {
    const { build } = schema;
    return this.svc.db
      .selectDistinctOn([build.environmentId], {
        environmentId: build.environmentId,
        id: build.id,
        number: build.number,
        host: build.sandboxProvider,
        startedBy: build.startedBy,
        status: build.status,
        error: build.error,
        createdAt: build.createdAt,
        finishedAt: build.finishedAt,
      })
      .from(build)
      .where(and(inArray(build.environmentId, ids), ready ? eq(build.status, "ready") : undefined))
      .orderBy(build.environmentId, desc(build.number));
  }

  private async summaries(actor: Actor, environments: (typeof schema.environment.$inferSelect)[], withReady: boolean) {
    if (!environments.length) return [];
    const ids = environments.map((environment) => environment.id);
    const [repositories, builds, readyBuilds, threads] = await Promise.all([
      this.svc.db
        .select()
        .from(schema.environmentRepository)
        .where(inArray(schema.environmentRepository.environmentId, ids))
        .orderBy(asc(schema.environmentRepository.position)),
      this.latestBuilds(ids, false),
      withReady ? this.latestBuilds(ids, true) : [],
      this.svc.db
        .select({
          environmentId: schema.thread.environmentId,
          threads: count(),
          awake: sql<number>`count(*) filter (where ${schema.sandbox.state} = 'awake')`.mapWith(Number),
        })
        .from(schema.thread)
        .leftJoin(schema.sandbox, eq(schema.sandbox.threadId, schema.thread.id))
        .where(and(eq(schema.thread.organizationId, actor.organizationId), inArray(schema.thread.environmentId, ids)))
        .groupBy(schema.thread.environmentId),
    ]);
    return environments.map((environment) => {
      const own = threads.find((thread) => thread.environmentId === environment.id);
      return {
        id: environment.id,
        name: environment.name,
        isDefault: environment.isDefault,
        repositories: repositories
          .filter((repository) => repository.environmentId === environment.id)
          .map((repository) => ({ id: repository.id, url: repository.url, ref: repository.ref, folder: repository.folder })),
        sandboxProvider: environment.sandboxProvider,
        build: this.buildSummary(builds.find((build) => build.environmentId === environment.id)),
        readyBuild: this.buildSummary(readyBuilds.find((build) => build.environmentId === environment.id)),
        threads: own?.threads ?? 0,
        awake: own?.awake ?? 0,
        createdAt: environment.createdAt.toISOString(),
      };
    });
  }

  async environmentsList(actor: Actor) {
    const rows = await this.svc.db
      .select()
      .from(schema.environment)
      .where(eq(schema.environment.organizationId, actor.organizationId))
      .orderBy(asc(schema.environment.createdAt));
    return (await this.summaries(actor, rows, false)).map(({ readyBuild: _, ...summary }) => summary);
  }

  async environmentsGet(actor: Actor, input: { id: string }) {
    const environment = await this.environmentRow(actor, input.id);
    const [[summary], variables] = await Promise.all([
      this.summaries(actor, [environment], true),
      this.svc.db
        .select()
        .from(schema.environmentVariable)
        .where(eq(schema.environmentVariable.environmentId, environment.id))
        .orderBy(asc(schema.environmentVariable.name)),
    ]);
    return {
      ...summary!,
      setupScript: environment.setupScript,
      system: environment.system,
      network: { ...environment.network, hosts: [...environment.network.hosts] },
      providers: environment.providers.enabled.filter(isProviderKind),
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
      url: normalizeRepositoryUrl(repository.url),
      ref: repository.ref ?? null,
      folder: repository.folder ?? folderFromUrl(repository.url),
    }));
    const folders = new Set<string>();
    for (const repository of out) {
      if (folders.has(repository.folder))
        throw new T3CloudError("invalid_input", `Two repositories use the folder "${repository.folder}". Give one another folder.`);
      folders.add(repository.folder);
    }
    return out;
  }

  private checkVariables(variables: readonly { name: string; value?: string; secret: boolean }[], requireValues = false) {
    const names = new Set<string>();
    for (const variable of variables) {
      if (requireValues && variable.value === undefined) throw new T3CloudError("invalid_input", `${variable.name} needs a value.`);
      if (names.has(variable.name)) throw new T3CloudError("invalid_input", `The variable ${variable.name} appears twice.`);
      names.add(variable.name);
      if (variable.name.startsWith("T3CLOUD")) throw new T3CloudError("invalid_input", "Variable names starting with T3CLOUD are reserved.");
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
      if (variable.value === undefined) {
        if (!stored) throw new T3CloudError("invalid_input", `${variable.name} needs a value.`);
        if (stored.secret === variable.secret) return { environmentId, name: variable.name, value: stored.value, secret: stored.secret };
        if (stored.secret)
          throw new T3CloudError("invalid_input", `${variable.name} was a secret. Give its value to make it a plain variable.`);
      }
      const value = variable.value ?? stored!.value;
      return {
        environmentId,
        name: variable.name,
        value: variable.secret ? cipher.seal(value, purpose.variable(environmentId, variable.name)) : value,
        secret: variable.secret,
      };
    });
    await this.svc.db.delete(schema.environmentVariable).where(eq(schema.environmentVariable.environmentId, environmentId));
    if (rows.length) await this.svc.db.insert(schema.environmentVariable).values(rows);
  }

  private async writeRepositories(environmentId: string, repositories: ReturnType<UseCases["checkRepositories"]>, firstId?: string) {
    const existing = await this.svc.db
      .select()
      .from(schema.environmentRepository)
      .where(eq(schema.environmentRepository.environmentId, environmentId));
    const sameRepository = (repository: { url: string; folder: string }) => `${repository.url}\n${repository.folder}`;
    const keep = new Map(existing.map((repository) => [sameRepository(repository), repository.id]));
    const rows = repositories.map((repository, position) => ({
      id: keep.get(sameRepository(repository)) ?? (position === 0 && firstId ? firstId : crypto.randomUUID()),
      environmentId,
      position,
      url: repository.url,
      ref: repository.ref,
      folder: repository.folder,
    }));
    await this.svc.db.delete(schema.environmentRepository).where(eq(schema.environmentRepository.environmentId, environmentId));
    if (rows.length) await this.svc.db.insert(schema.environmentRepository).values(rows);
    const kept = new Set(rows.map((row) => row.id));
    return { hadNone: existing.length === 0, removed: existing.filter((repository) => !kept.has(repository.id)) };
  }

  private async assertNameFree(actor: Actor, name: string) {
    const [taken] = await this.svc.db
      .select({ id: schema.environment.id })
      .from(schema.environment)
      .where(and(eq(schema.environment.organizationId, actor.organizationId), eq(schema.environment.name, name)));
    if (taken) throw new T3CloudError("conflict", `An environment named "${name}" already exists.`);
  }

  environmentsCreate(actor: Actor, input: In<typeof Ops.environmentsCreate>) {
    return this.createEnvironment(actor, input);
  }

  async createEnvironmentForProject(actor: Actor, projectId: string, input: { name: string; url: string }) {
    const [[repository], [environment]] = await Promise.all([
      this.svc.db.select({ id: schema.environmentRepository.id }).from(schema.environmentRepository).where(eq(schema.environmentRepository.id, projectId)),
      this.svc.db.select({ id: schema.environment.id }).from(schema.environment).where(eq(schema.environment.id, projectId)),
    ]);
    if (repository || environment) throw new T3CloudError("conflict", "That project id is taken.");
    const names = await this.svc.db.select({ name: schema.environment.name }).from(schema.environment)
      .where(eq(schema.environment.organizationId, actor.organizationId));
    const taken = new Set([DEFAULT_ENVIRONMENT, ...names.map(({ name }) => name)]);
    let name = input.name.trim().slice(0, 64).trim();
    for (let copy = 2; taken.has(name); copy++) name = `${input.name.trim().slice(0, 58).trim()} ${copy}`;
    return this.createEnvironment(actor, { name, repositories: [{ url: input.url }] }, projectId);
  }

  private async createEnvironment(actor: Actor, input: In<typeof Ops.environmentsCreate>, firstRepositoryId?: string) {
    if (input.name === DEFAULT_ENVIRONMENT) throw new T3CloudError("conflict", "The name default is reserved for the initial environment.");
    const repositories = this.checkRepositories(input.repositories ?? []);
    this.checkVariables(input.variables ?? [], true);
    const chosen = input.sandboxProvider ?? null;
    if (chosen) await this.checkConfigured(actor.organizationId, chosen);
    await this.checkSize(actor.organizationId, chosen, input.resources);
    await this.checkSupport(actor.organizationId, chosen, input);
    await this.assertNameFree(actor, input.name);
    const [environment] = await this.svc.db
      .insert(schema.environment)
      .values({
        organizationId: actor.organizationId,
        name: input.name,
        setupScript: input.setupScript ?? "",
        ...environmentColumns(input),
        resources: input.resources ?? (await this.initialResources(actor.organizationId, chosen)),
        createdBy: actor.userId,
      })
      .returning();
    await this.writeRepositories(environment!.id, repositories, firstRepositoryId);
    await this.writeVariables(environment!.id, actor.organizationId, input.variables ?? []);
    await publishProjects(this.svc, this.fleet.shells, actor.organizationId);
    await this.fleet.startBuildIfPossible(actor.organizationId, environment!.id, actor.userId);
    return this.environmentsGet(actor, { id: environment!.id });
  }

  async environmentsUpdate(actor: Actor, input: In<typeof Ops.environmentsUpdate>) {
    const environment = await this.environmentRow(actor, input.id);
    const chosen = input.sandboxProvider === undefined ? environment.sandboxProvider : input.sandboxProvider;
    const moves = chosen !== environment.sandboxProvider;
    if (moves && chosen) await this.checkConfigured(actor.organizationId, chosen);
    await this.checkSize(actor.organizationId, chosen, input.resources);
    await this.checkSupport(actor.organizationId, chosen, moves ? { network: environment.network, system: environment.system, ...input } : input);
    const resources = input.resources ?? (moves ? await this.movedResources(actor.organizationId, environment, chosen) : null);
    if (input.name && input.name !== environment.name) {
      if (input.name === DEFAULT_ENVIRONMENT && !environment.isDefault)
        throw new T3CloudError("conflict", "The name default is reserved for the initial environment.");
      await this.assertNameFree(actor, input.name);
    }
    if (input.variables) this.checkVariables(input.variables);
    const repositories = input.repositories ? this.checkRepositories(input.repositories) : null;
    await this.svc.db
      .update(schema.environment)
      .set({
        ...(input.name ? { name: input.name } : {}),
        ...(input.setupScript !== undefined ? { setupScript: input.setupScript } : {}),
        ...environmentColumns(input),
        ...(resources ? { resources: { ...resources } } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.environment.id, environment.id));
    if (repositories) {
      const { hadNone, removed } = await this.writeRepositories(environment.id, repositories);
      const gone = [...removed.map((repository) => repository.id), ...(hadNone && repositories.length ? [environment.id] : [])];
      this.fleet.shells.publish(actor.organizationId, ...gone.map((projectId) => ({ kind: "project.removed", projectId })));
    }
    if (input.variables) await this.writeVariables(environment.id, actor.organizationId, input.variables);
    await publishProjects(this.svc, this.fleet.shells, actor.organizationId);
    const changesBuild =
      repositories !== null ||
      input.setupScript !== undefined ||
      input.network !== undefined ||
      input.providers !== undefined ||
      input.system !== undefined ||
      input.resources !== undefined ||
      input.sandboxProvider !== undefined ||
      input.variables !== undefined;
    if (changesBuild) await this.fleet.startBuildIfPossible(actor.organizationId, environment.id, actor.userId);
    return this.environmentsGet(actor, { id: environment.id });
  }

  async environmentsDelete(actor: Actor, input: { id: string }) {
    const environment = await this.environmentRow(actor, input.id);
    if (environment.isDefault) throw new T3CloudError("conflict", "The default environment cannot be deleted.");
    const projects = await projectsOf(this.svc, actor.organizationId, environment.id);
    await this.fleet.deleteEnvironmentResources(environment.id);
    await this.svc.db.delete(schema.environment).where(eq(schema.environment.id, environment.id));
    this.fleet.shells.publish(actor.organizationId, ...projects.map((project) => ({ kind: "project.removed", projectId: project.id })));
    await publishProjects(this.svc, this.fleet.shells, actor.organizationId);
    return { ok: true as const };
  }

  private async buildRow(actor: Actor, id: string) {
    const [row] = await this.svc.db
      .select()
      .from(schema.build)
      .where(and(eq(schema.build.id, id), eq(schema.build.organizationId, actor.organizationId)));
    if (!row) throw new T3CloudError("not_found", "No such build.");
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
      hostedUrl: hostedPairingUrl(host, code),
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
      kind: row.linkAccess === null ? "app" as const : "machine" as const,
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
    if (!updated.length) throw new T3CloudError("not_found", "No such connection.");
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
      title: row.thread.title ? cipher.open(row.thread.title, purpose.threadTitle(row.thread.id)) : null,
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
    if (!row) throw new T3CloudError("not_found", "No such thread.");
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
    return this.fleet.github.auth(actor, input);
  }

  async repositoriesAvailable(actor: Actor, input: { query?: string }) {
    const connected = await this.fleet.github.available(actor).catch(async (error) => {
      if (await this.fleet.github.credentialToken(actor)) return null;
      throw error;
    });
    const token = connected ? null : await this.fleet.github.credentialToken(actor);
    const repositories = connected ?? (token ? await this.fleet.github.availableWithToken(token) : []);
    const query = input.query?.toLowerCase() ?? "";
    return repositories.filter((repository) => repository.fullName.toLowerCase().includes(query));
  }

  async usageGet(actor: Actor, input: { month?: string }) {
    const { organizationId, userId } = actor;
    const month = input.month ?? currentMonth();
    const [rows, { rates }, running, environments, threads, cipher] = await Promise.all([
      this.fleet.usage.month(organizationId, month),
      this.fleet.limits.read(organizationId),
      this.fleet.limits.running(organizationId),
      this.svc.db.select({ id: schema.environment.id, name: schema.environment.name }).from(schema.environment)
        .where(eq(schema.environment.organizationId, organizationId)),
      this.svc.db.select({ id: schema.thread.id, title: schema.thread.title }).from(schema.thread)
        .where(and(eq(schema.thread.organizationId, organizationId), eq(schema.thread.ownerUserId, userId))),
      this.svc.keys.cipher(organizationId),
    ]);
    const names = new Map(environments.map(({ id, name }) => [id, name]));
    const titles = new Map(threads.map(({ id, title }) => [id, title && cipher.open(title, purpose.threadTitle(id))]));
    const by = (list: readonly UsedHours[], idOf: (row: UsedHours) => string) =>
      [...Map.groupBy(list, idOf)]
        .map(([id, own]) => ({ id, ...figuresOf(own, rates) }))
        .sort((a, b) => (b.estimatedUsd ?? 0) - (a.estimatedUsd ?? 0) || b.hours - a.hours);
    return {
      month,
      running,
      ...figuresOf(rows, rates),
      environments: by(rows, ({ environmentId }) => environmentId).map((row) => ({ ...row, name: names.get(row.id) ?? null })),
      threads: by(rows.filter((row) => row.threadId !== null && row.userId === userId), ({ threadId }) => threadId!)
        .slice(0, TOP_THREADS)
        .map((row) => ({ ...row, title: titles.get(row.id) ?? null })),
      providers: by(rows, ({ sandboxProvider }) => sandboxProvider)
        .map((row) => ({ ...row, name: row.id === "local" ? "Local" : (SANDBOX_PROVIDERS[row.id as SandboxProviderId]?.name ?? row.id) })),
    };
  }

  async usageLimits(actor: Actor) {
    const { maxRunning, monthlyBudgetUsd, monthlyHours, rates } = await this.fleet.limits.read(actor.organizationId);
    return {
      maxRunning, monthlyBudgetUsd, monthlyHours,
      rates: SANDBOX_PROVIDER_IDS.flatMap((provider) => (rates[provider] ? [{ provider, ...rates[provider] }] : [])),
    };
  }

  async usageSetLimits(actor: Actor, input: In<typeof Ops.usageSetLimits>) {
    await this.fleet.limits.change(actor.organizationId, input);
    return this.usageLimits(actor);
  }
}
