import { BerthError, type InputOf, type OutputOf, type providersAuth } from "@berth/contract";
import { and, eq } from "drizzle-orm";
import { environment, providerAccount } from "@berth/db/schema";
import { execOk, installScripts, launcherProfile, replaceSecretFile } from "../sandbox/commands.ts";
import type { SandboxAccount } from "../sandbox/provider.ts";
import { shellQuote } from "../sandbox/upstream.ts";
import { purpose } from "../vault/vault.ts";
import { KeyedQueue } from "./keyed-queue.ts";
import { claudePrefix, codexPrefix, ProviderLogin, type ClaudeLogin, type Lease } from "./provider-login.ts";
import type { Actor, Services } from "./services.ts";

type Request = InputOf<typeof providersAuth>;
type State = OutputOf<typeof providersAuth>;
type Owner = Pick<Actor, "organizationId" | "userId">;
type Account = typeof providerAccount.$inferSelect;
type Flow = { id: string; owner: Owner; provider: Request["provider"]; login: ProviderLogin };
export type CodexBinding = { id: string; ref: string; owner: Owner; expiresAt: number };
export type ClaudeBinding = { ref: string; owner: Owner; expiresAt: number };
export type Installed = { codex: CodexBinding | null; claude: ClaudeBinding; profile: string };

const wrapper = Bun.file(new URL("../sandbox/agents/codex.mjs", import.meta.url)).text();
const owned = ({ organizationId, userId }: Owner) =>
  and(eq(providerAccount.organizationId, organizationId), eq(providerAccount.userId, userId));
const queueKey = (owner: Owner, provider: Request["provider"]) => JSON.stringify([owner.organizationId, owner.userId, provider]);
const unavailable = () => new BerthError("provider_error", "Provider sign-in failed. Check your CLI installation or reconnect in Credentials.");
const refreshMargin = 5 * 60_000;
const discoveryRetryMs = 10 * 60_000;

const CODEX_LAUNCHER = [
  "#!/bin/sh",
  'dir=$(dirname "$0")',
  'if [ ! -r "$dir/lease" ]; then exec "$BERTH_CODEX" "$@"; fi',
  "unset OPENAI_API_KEY",
  'case " $* " in',
  '  *" --help "*) exec "$BERTH_CODEX" "$@" ;;',
  '  *" app-server "*) exec node "$dir/codex.mjs" "$BERTH_CODEX" "$@" ;;',
  '  *) exec "$BERTH_CODEX" "$@" ;;',
  "esac",
].join("\n");

const CLAUDE_LAUNCHER = [
  "#!/bin/sh",
  'dir=$(dirname "$0")',
  'if [ -r "$dir/claude-token" ]; then',
  '  CLAUDE_CODE_OAUTH_TOKEN=$(cat "$dir/claude-token")',
  "  export CLAUDE_CODE_OAUTH_TOKEN",
  "  unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN",
  'elif [ -r "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.credentials.json" ]; then',
  "  unset CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN",
  "fi",
  'exec "$BERTH_CLAUDE" "$@"',
].join("\n");

const CLAUDE_CREDENTIALS = 'file="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.credentials.json"';
const CLAUDE_OWN_LOGIN = `grep -q '"refreshToken"' "$file" 2>/dev/null`;

function claudeLease(saved: string) {
  const { refreshToken: _, refreshTokenExpiresAt: __, ...lease } =
    JSON.parse(saved.slice(claudePrefix.length)) as ClaudeLogin & { refreshTokenExpiresAt?: number };
  return lease;
}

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
  private readonly discoveries = new Map<string, number>();
  private readonly queue = new KeyedQueue();

  constructor(
    private readonly svc: Services,
    private readonly account: (org: string) => Promise<SandboxAccount>,
    private readonly notify: (owner: Owner, accountsChanged: boolean) => Promise<void>,
  ) {}

  private agentsDir(ref: string) {
    return this.svc.provider.root(ref) + "/agents";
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
    if (codex && !codex.models) this.discoverModels(owner, codex.id);
    return rows;
  }

  private discoverModels(owner: Owner, id: string) {
    const last = this.discoveries.get(id);
    if (last !== undefined && Date.now() - last < discoveryRetryMs) return;
    this.discoveries.set(id, Date.now());
    const key = queueKey(owner, "codex");
    void this.queue.run(key, async () => {
      const match = and(owned(owner), eq(providerAccount.id, id), eq(providerAccount.provider, "codex"));
      const [row] = await this.svc.db.select().from(providerAccount).where(match);
      if (!row || row.models) return false;
      const cipher = await this.svc.keys.cipher(owner.organizationId);
      const saved = cipher.open(row.secret, purpose.providerAccount(owner, "codex"));
      if (!saved.startsWith(codexPrefix)) return false;
      const result = await new ProviderLogin("codex", saved, false).result;
      if (result.phase !== "succeeded") return false;
      await this.svc.db.update(providerAccount).set({
        models: result.models ?? [], secret: cipher.seal(result.credential, purpose.providerAccount(owner, "codex")),
      }).where(match);
      if (result.lease) this.leases.set(row.id, validLease(result.lease));
      this.discoveries.delete(id);
      return true;
    }).then(async (found) => {
      if (found) await this.notify(owner, false);
    }).catch((error) =>
      console.error("[t3cloud] Codex model discovery failed", error));
  }

  async auth(actor: Actor, input: Request): Promise<State> {
    if (!this.svc.config.personalProviders || actor.via === "api-key")
      throw new BerthError("forbidden", "Personal sign-in requires a personal session on a private t3cloud.");
    const needsFlow = input.action === "complete" || input.action === "poll" || input.action === "cancel";
    if (needsFlow !== Boolean(input.flowId) || (input.code !== undefined && input.action !== "complete"))
      throw new BerthError("invalid_input", "Invalid sign-in parameters.");
    const key = queueKey(actor, input.provider);
    const state = await this.queue.run(key, async () => {
      const flow = this.flows.get(key);
      if (input.action === "disconnect") {
        if (flow) this.discard(key, flow);
        const [account] = await this.svc.db.delete(providerAccount)
          .where(and(owned(actor), eq(providerAccount.provider, input.provider))).returning();
        if (account) await this.retire(account);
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
    if (state.phase === "unauthenticated" || state.phase === "succeeded") await this.notify(actor, true);
    return state;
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
    const secret = cipher.seal(state.credential, purpose.providerAccount(flow.owner, provider));
    const [previous] = await this.svc.db.select().from(providerAccount)
      .where(and(owned(flow.owner), eq(providerAccount.provider, provider)));
    const [saved] = await this.svc.db.insert(providerAccount).values({ id: flowId, organizationId, userId, provider, secret, models: state.models ?? null })
      .onConflictDoUpdate({
        target: [providerAccount.organizationId, providerAccount.userId, providerAccount.provider],
        set: { secret, models: state.models ?? null, createdAt: new Date() },
      })
      .returning({ id: providerAccount.id });
    this.flows.delete(key);
    if (previous) await this.retire(previous);
    if (lease) this.leases.set(saved!.id, lease);
    return { phase: "succeeded" };
  }

  private async retire(row: Account) {
    if (row.provider !== "codex") return;
    this.leases.delete(row.id);
    const cipher = await this.svc.keys.cipher(row.organizationId);
    const ref = cipher.open(row.secret, purpose.providerAccount(row, row.provider));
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
      if (all || flow.login.expiresAt <= Date.now()) await this.queue.run(key, async () => {
        if (this.flows.get(key) === flow) this.discard(key, flow);
      });
    }
  }

  async inUse(organizationId: string, id: string) {
    const [row] = await this.svc.db.select({ id: providerAccount.id }).from(providerAccount)
      .where(and(eq(providerAccount.organizationId, organizationId), eq(providerAccount.id, id)));
    return Boolean(row);
  }

  async install(owner: Owner & { environmentId: string }, account: SandboxAccount, ref: string, enabled: readonly string[]): Promise<Installed> {
    const claude = { ref, owner: { organizationId: owner.organizationId, userId: owner.userId }, expiresAt: Infinity };
    const none = { codex: null, claude, profile: "" };
    if (!this.svc.config.personalProviders) return none;
    const [rows, [current]] = await Promise.all([
      this.svc.db.select().from(providerAccount).where(owned(owner)),
      this.svc.db.select({ providers: environment.providers }).from(environment)
        .where(and(eq(environment.organizationId, owner.organizationId), eq(environment.id, owner.environmentId))),
    ]);
    if (!current) return none;
    const offered = rows.filter((row) => enabled.includes(row.provider) && current.providers.enabled.includes(row.provider));
    if (!offered.length) return none;
    const dir = this.agentsDir(ref);
    const scripts: Record<string, string> = {};
    for (const row of offered) {
      if (row.provider === "claudeAgent") scripts.claude = CLAUDE_LAUNCHER;
      else if (row.provider === "codex") {
        scripts.codex = CODEX_LAUNCHER;
        scripts["codex.mjs"] = await wrapper;
      }
    }
    await installScripts(this.svc.provider, account, ref, dir, scripts);
    if (scripts.claude) {
      claude.expiresAt = 0;
      await this.updateClaude(claude, account).catch((error) => console.error("[t3cloud] could not lease Claude to a new thread", error));
    }
    const row = offered.find((candidate) => candidate.provider === "codex");
    const codex = row ? { id: row.id, ref, owner: { organizationId: owner.organizationId, userId: owner.userId }, expiresAt: 0 } : null;
    if (codex) await this.update(codex, account).catch((error) => console.error("[t3cloud] could not lease Codex to a new thread", error));
    return { codex, claude, profile: launcherProfile(dir, Object.keys(scripts).filter((name) => !name.includes("."))) };
  }

  async updateClaude(binding: ClaudeBinding, account: SandboxAccount) {
    if (!this.svc.config.personalProviders || binding.expiresAt > Date.now() + refreshMargin) return;
    const { owner, ref } = binding;
    const sandbox = this.svc.provider;
    const dir = this.agentsDir(ref);
    const token = dir + "/claude-token";
    const found = await sandbox.exec(account, ref, `test -x ${shellQuote(dir + "/claude")} && { test ! -e ${shellQuote(token)} || echo token; }`);
    if (found.exitCode) {
      binding.expiresAt = Infinity;
      return;
    }
    const renewed = await this.queue.run(queueKey(owner, "claudeAgent"), async () => {
      const match = and(owned(owner), eq(providerAccount.provider, "claudeAgent"));
      const [row] = await this.svc.db.select().from(providerAccount).where(match);
      if (!row) {
        await execOk(sandbox, account, ref, "remove the Claude sign-in",
          `rm -f ${shellQuote(token)}; ${CLAUDE_CREDENTIALS}; ${CLAUDE_OWN_LOGIN} || rm -f "$file"`);
        binding.expiresAt = Infinity;
        return false;
      }
      const key = purpose.providerAccount(owner, "claudeAgent");
      const cipher = await this.svc.keys.cipher(owner.organizationId);
      const saved = cipher.open(row.secret, key);
      if (!saved.startsWith(claudePrefix)) {
        await replaceSecretFile(sandbox, account, ref, token, saved);
        binding.expiresAt = Infinity;
        return false;
      }
      let lease = claudeLease(saved);
      const expiring = lease.expiresAt <= Date.now() + refreshMargin;
      if (expiring) {
        const result = await new ProviderLogin("claudeAgent", saved).result;
        if (result.phase !== "succeeded") throw unavailable();
        await this.svc.db.update(providerAccount).set({ secret: cipher.seal(result.credential, key) })
          .where(and(match, eq(providerAccount.id, row.id)));
        lease = claudeLease(result.credential);
      }
      if (found.stdout.trim()) await installScripts(sandbox, account, ref, dir, { claude: CLAUDE_LAUNCHER });
      const next = dir + "/claude-login";
      await sandbox.writeFile(account, ref, next, JSON.stringify({ claudeAiOauth: lease }));
      await execOk(sandbox, account, ref, "write the Claude sign-in",
        `rm -f ${shellQuote(token)}; ${CLAUDE_CREDENTIALS}; if ${CLAUDE_OWN_LOGIN}; then rm -f ${shellQuote(next)}; ` +
        `else mkdir -p "$(dirname "$file")" && chmod 600 ${shellQuote(next)} && mv ${shellQuote(next)} "$file"; fi`);
      binding.expiresAt = lease.expiresAt;
      return expiring;
    });
    if (renewed) void this.notify(owner, true).catch((error) => console.error("[t3cloud] could not share a renewed Claude sign-in", error));
  }

  async update(binding: CodexBinding, account: SandboxAccount) {
    if (!this.svc.config.personalProviders || binding.expiresAt > Date.now() + refreshMargin) return;
    const key = queueKey(binding.owner, "codex");
    const sandbox = this.svc.provider;
    const lease = this.agentsDir(binding.ref) + "/lease";
    return this.queue.run(key, async () => {
      const [row] = await this.svc.db.select().from(providerAccount)
        .where(and(owned(binding.owner), eq(providerAccount.provider, "codex"), eq(providerAccount.id, binding.id)));
      if (!row) {
        await execOk(sandbox, account, binding.ref, "remove the Codex lease", "rm -f " + shellQuote(lease));
        binding.expiresAt = Infinity;
        return;
      }
      let current = this.leases.get(binding.id);
      if (!current || current.expiresAt <= Date.now() + refreshMargin) {
        current = await this.renew(row, binding, account);
        this.leases.set(binding.id, current);
      }
      await replaceSecretFile(sandbox, account, binding.ref, lease, JSON.stringify(current));
      binding.expiresAt = current.expiresAt;
    }).catch(() => { throw unavailable(); });
  }

  private async renew(row: Account, binding: CodexBinding, account: SandboxAccount) {
    const key = purpose.providerAccount(binding.owner, "codex");
    const cipher = await this.svc.keys.cipher(row.organizationId);
    const saved = cipher.open(row.secret, key);
    if (saved.startsWith(codexPrefix)) {
      const result = await new ProviderLogin("codex", saved).result;
      if (result.phase !== "succeeded") throw unavailable();
      if (result.credential !== saved || result.models?.length) {
        await this.svc.db.update(providerAccount).set({ secret: cipher.seal(result.credential, key), ...(result.models?.length ? { models: result.models } : {}) })
          .where(and(owned(binding.owner), eq(providerAccount.provider, "codex"), eq(providerAccount.id, binding.id)));
      }
      return validLease(result.lease!);
    }
    const sandbox = this.svc.provider;
    await sandbox.resume(account, saved);
    try {
      const stdout = await execOk(sandbox, account, saved, "renew Codex",
        "cd " + shellQuote(sandbox.root(saved)) + " && node setup.mjs codex renew", { timeoutMs: 40_000 });
      return validLease(JSON.parse(stdout));
    } finally {
      await sandbox.pause(account, saved);
    }
  }
}
