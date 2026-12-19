import { BerthError, type InputOf, type OutputOf, type providersAuth } from "@berth/contract";
import { and, eq } from "drizzle-orm";
import { environment, providerAccount } from "@berth/db/schema";
import type { SandboxAccount } from "../sandbox/provider.ts";
import { shellQuote } from "../sandbox/upstream.ts";
import { codexPrefix, ProviderLogin, type Lease } from "./provider-login.ts";
import type { Actor, Services } from "./services.ts";

type Request = InputOf<typeof providersAuth>;
type State = OutputOf<typeof providersAuth>;
type Owner = Pick<Actor, "organizationId" | "userId">;
type Account = typeof providerAccount.$inferSelect;
type Flow = { id: string; owner: Owner; provider: Request["provider"]; login: ProviderLogin };
export type CodexBinding = { id: string; ref: string; owner: Owner; expiresAt: number };

const wrapper = Bun.file(new URL("../sandbox/agents/codex.mjs", import.meta.url));
const owned = ({ organizationId, userId }: Owner) =>
  and(eq(providerAccount.organizationId, organizationId), eq(providerAccount.userId, userId));
const ownerKey = (owner: Owner, provider: Request["provider"]) => JSON.stringify([owner.organizationId, owner.userId, provider]);
const unavailable = () => new BerthError("provider_error", "Provider sign-in failed. Check your CLI installation or reconnect in Credentials.");
const refreshMargin = 5 * 60_000;

function validLease(value: Lease): Lease {
  if (!value || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now() ||
      typeof value.accessToken !== "string" || !value.accessToken || !value.chatgptAccountId) throw unavailable();
  return {
    accessToken: value.accessToken,
    chatgptAccountId: value.chatgptAccountId,
    chatgptPlanType: value.chatgptPlanType,
    expiresAt: value.expiresAt,
  };
}

export class PersonalProviders {
  private readonly flows = new Map<string, Flow>();
  private readonly leases = new Map<string, Lease>();
  private readonly locks = new Map<string, Promise<void>>();

  constructor(
    private readonly svc: Services,
    private readonly account: (org: string) => Promise<SandboxAccount>,
    private readonly notify: (owner: Owner) => void,
  ) {}

  private async serial<T>(key: string, task: () => Promise<T>) {
    const old = this.locks.get(key) ?? Promise.resolve();
    const result = old.then(task);
    const settled = result.then(() => {}, () => {});
    this.locks.set(key, settled);
    try {
      return await result;
    } finally {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    }
  }

  async list(actor: Actor) {
    if (actor.via === "api-key") throw new BerthError("forbidden", "Sign in to manage provider accounts.");
    if (!this.svc.config.personalProviders) return { enabled: false, connected: [] };
    const rows = await this.svc.db.select({ provider: providerAccount.provider }).from(providerAccount).where(owned(actor));
    return { enabled: true, connected: rows.map((row) => row.provider) };
  }

  async catalogs(owner: Owner) {
    if (!this.svc.config.personalProviders) return [];
    const rows = await this.svc.db.select({
      id: providerAccount.id, provider: providerAccount.provider, models: providerAccount.models, createdAt: providerAccount.createdAt,
    }).from(providerAccount).where(owned(owner));
    const codex = rows.find((row) => row.provider === "codex");
    if (codex && !codex.models) {
      const key = ownerKey(owner, "codex");
      await this.serial(key, async () => {
        const match = and(owned(owner), eq(providerAccount.id, codex.id), eq(providerAccount.provider, "codex"));
        const [row] = await this.svc.db.select().from(providerAccount).where(match);
        if (!row) return;
        if (row.models) {
          codex.models = row.models;
          return;
        }
        const cipher = await this.svc.keys.cipher(owner.organizationId);
        const saved = cipher.open(row.secret, key);
        if (!saved.startsWith(codexPrefix)) return;
        const result = await new ProviderLogin("codex", saved, false).result;
        if (result.phase !== "succeeded") return;
        codex.models = result.models ?? [];
        await this.svc.db.update(providerAccount).set({
          models: codex.models, secret: cipher.seal(result.credential, key),
        }).where(match);
        if (result.lease) this.leases.set(row.id, validLease(result.lease));
      }).catch(() => undefined);
    }
    return rows;
  }

  async auth(actor: Actor, input: Request): Promise<State> {
    if (!this.svc.config.personalProviders || actor.via === "api-key")
      throw new BerthError("forbidden", "Personal sign-in requires a personal session on a private berth.");
    const needsFlow = input.action === "complete" || input.action === "poll" || input.action === "cancel";
    if (needsFlow !== Boolean(input.flowId) || (input.code !== undefined && input.action !== "complete"))
      throw new BerthError("invalid_input", "Invalid sign-in parameters.");
    const key = ownerKey(actor, input.provider);
    return this.serial(key, async () => {
      const flow = this.flows.get(key);
      if (input.action === "disconnect") {
        if (flow) this.discard(key, flow);
        const [account] = await this.svc.db.delete(providerAccount)
          .where(and(owned(actor), eq(providerAccount.provider, input.provider))).returning();
        if (account) await this.retire(account);
        this.notify(actor);
        return { phase: "unauthenticated" } as State;
      }
      if (input.action === "start") {
        if (flow) this.discard(key, flow);
        return this.start(actor, key, input.provider);
      }
      if (!flow || input.flowId !== flow.id) throw new BerthError("not_found", "No such sign-in.");
      if (input.action === "cancel" || flow.login.expiresAt <= Date.now()) {
        this.discard(key, flow);
        return { phase: "cancelled" } as State;
      }
      return this.advance(key, flow, input);
    }).catch((error) => {
      if (error instanceof BerthError) throw error;
      throw unavailable();
    });
  }

  private start(owner: Owner, key: string, provider: Request["provider"]): State {
    const id = crypto.randomUUID();
    const login = new ProviderLogin(provider);
    this.flows.set(key, { id, owner, provider, login });
    return { phase: "starting", flowId: id };
  }

  private async advance(key: string, flow: Flow, input: Request): Promise<State> {
    const { provider, login, id: flowId } = flow;
    if (input.action === "complete") login.complete(input.code);
    const state = login.state;
    if (state.phase === "failed") {
      this.discard(key, flow);
      return state;
    }
    if (state.phase !== "succeeded")
      return { ...state, flowId, expiresAt: new Date(login.expiresAt).toISOString() };
    const lease = provider === "codex" ? validLease(state.lease!) : null;
    const { organizationId, userId } = flow.owner;
    const cipher = await this.svc.keys.cipher(organizationId);
    const secret = cipher.seal(state.credential, key);
    const [previous] = await this.svc.db.select().from(providerAccount)
      .where(and(owned(flow.owner), eq(providerAccount.provider, provider)));
    await this.svc.db.insert(providerAccount).values({ id: flowId, organizationId, userId, provider, secret, models: state.models ?? null })
      .onConflictDoUpdate({
        target: [providerAccount.organizationId, providerAccount.userId, providerAccount.provider],
        set: { id: flowId, secret, models: state.models ?? null, createdAt: new Date() },
      });
    this.flows.delete(key);
    if (lease) this.leases.set(flowId, lease);
    if (previous) await this.retire(previous);
    this.notify(flow.owner);
    return { phase: "succeeded" };
  }

  private async retire(row: Account) {
    if (row.provider !== "codex") return;
    this.leases.delete(row.id);
    const cipher = await this.svc.keys.cipher(row.organizationId);
    const ref = cipher.open(row.secret, ownerKey(row, row.provider));
    if (ref.startsWith(codexPrefix)) return;
    const account = await this.account(row.organizationId);
    await this.svc.provider.kill(account, ref).catch(() => undefined);
  }

  private discard(key: string, flow: Flow) {
    this.flows.delete(key);
    flow.login.cancel();
  }

  async expire(all = false) {
    for (const [key, flow] of this.flows) {
      if (all || flow.login.expiresAt <= Date.now()) await this.serial(key, async () => {
        if (this.flows.get(key) === flow) this.discard(key, flow);
      });
    }
  }

  async inUse(organizationId: string, id: string) {
    const [row] = await this.svc.db.select({ id: providerAccount.id }).from(providerAccount)
      .where(and(eq(providerAccount.organizationId, organizationId), eq(providerAccount.id, id)));
    return Boolean(row);
  }

  async install(owner: Owner & { environmentId: string }, account: SandboxAccount, ref: string, enabled: readonly string[], env: Record<string, string>) {
    if (!this.svc.config.personalProviders) return null;
    const rows = await this.svc.db.select().from(providerAccount).where(owned(owner));
    if (!rows.length) return null;
    const [current] = await this.svc.db.select({ providers: environment.providers }).from(environment)
      .where(and(eq(environment.organizationId, owner.organizationId), eq(environment.id, owner.environmentId)));
    if (!current) return null;
    let binding: CodexBinding | null = null;
    for (const row of rows) {
      if (!enabled.includes(row.provider) || !current.providers.enabled.includes(row.provider)) continue;
      if (row.provider === "claudeAgent") {
        const cipher = await this.svc.keys.cipher(owner.organizationId);
        env.CLAUDE_CODE_OAUTH_TOKEN = cipher.open(row.secret, ownerKey(owner, row.provider));
        delete env.ANTHROPIC_API_KEY;
        delete env.ANTHROPIC_AUTH_TOKEN;
      } else if (row.provider === "codex") {
        binding = { id: row.id, ref, owner: { organizationId: owner.organizationId, userId: owner.userId }, expiresAt: 0 };
        const sandbox = this.svc.provider;
        const bin = sandbox.root(ref) + "/agents";
        const mkdir = await sandbox.exec(account, ref, "mkdir -m 700 " + shellQuote(bin));
        if (mkdir.exitCode) throw unavailable();
        await sandbox.writeFile(account, ref, bin + "/codex.mjs", await wrapper.text());
        await sandbox.writeFile(account, ref, bin + "/codex", [
          "#!/bin/sh",
          'dir=$(dirname "$0")',
          'if [ ! -r "$dir/lease" ]; then exec "$BERTH_CODEX" "$@"; fi',
          'case " $* " in',
          '  *" --help "*) exec "$BERTH_CODEX" "$@" ;;',
          '  *" app-server "*) exec node "$dir/codex.mjs" "$BERTH_CODEX" "$@" ;;',
          '  *) exec "$BERTH_CODEX" "$@" ;;',
          'esac',
        ].join("\n"));
        const result = await sandbox.exec(account, ref, "chmod 700 " + shellQuote(bin + "/codex"));
        if (result.exitCode) throw unavailable();
        delete env.OPENAI_API_KEY;
        await this.update(binding, account);
      }
    }
    return binding;
  }

  async update(binding: CodexBinding, account: SandboxAccount) {
    if (!this.svc.config.personalProviders || binding.expiresAt > Date.now() + refreshMargin) return;
    const key = ownerKey(binding.owner, "codex");
    const sandbox = this.svc.provider;
    const dir = sandbox.root(binding.ref) + "/agents";
    return this.serial(key, async () => {
      const [row] = await this.svc.db.select().from(providerAccount)
        .where(and(owned(binding.owner), eq(providerAccount.provider, "codex"), eq(providerAccount.id, binding.id)));
      if (!row) {
        await sandbox.exec(account, binding.ref, "rm -f " + shellQuote(dir + "/lease"));
        binding.expiresAt = Infinity;
        return;
      }
      let lease = this.leases.get(binding.id);
      if (!lease || lease.expiresAt <= Date.now() + refreshMargin) {
        const cipher = await this.svc.keys.cipher(row.organizationId);
        const saved = cipher.open(row.secret, key);
        if (saved.startsWith(codexPrefix)) {
          const result = await new ProviderLogin("codex", saved).result;
          if (result.phase !== "succeeded") throw unavailable();
          lease = validLease(result.lease!);
          if (result.credential !== saved || result.models?.length) {
            await this.svc.db.update(providerAccount).set({ secret: cipher.seal(result.credential, key), ...(result.models?.length ? { models: result.models } : {}) })
              .where(and(owned(binding.owner), eq(providerAccount.provider, "codex"), eq(providerAccount.id, binding.id)));
          }
        } else {
          await sandbox.resume(account, saved);
          try {
            const result = await sandbox.exec(account, saved, "cd " + shellQuote(sandbox.root(saved)) + " && node setup.mjs codex renew", { timeoutMs: 40_000 });
            if (result.exitCode) throw unavailable();
            lease = validLease(JSON.parse(result.stdout));
          } finally {
            await sandbox.pause(account, saved);
          }
        }
        this.leases.set(binding.id, lease);
      }
      await sandbox.writeFile(account, binding.ref, dir + "/next", JSON.stringify(lease));
      const move = await sandbox.exec(account, binding.ref, "cd " + shellQuote(dir) + " && mv next lease && chmod 600 lease");
      if (move.exitCode) throw unavailable();
      binding.expiresAt = lease.expiresAt;
    }).catch(() => { throw unavailable(); });
  }
}
