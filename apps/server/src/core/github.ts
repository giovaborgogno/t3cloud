import { randomBytes, sign } from "node:crypto";
import { T3CloudError, githubName, type githubAuth, type InputOf, type OutputOf } from "@t3cloud/contract";
import { and, eq } from "drizzle-orm";
import { credential, githubAccount as table, type BuildSettings, type sandbox } from "@t3cloud/db/schema";
import { shellQuote } from "../sandbox/shell-quote.ts";
import { purpose } from "../vault/vault.ts";
import { KeyedQueue } from "./keyed-queue.ts";
import { challengeOf, newVerifier } from "./pkce.ts";
import type { Actor, Owner, Services } from "./services.ts";

type Request = InputOf<typeof githubAuth>;
type Identity = { id: number; login: string };
type Registration = { id: number; slug: string; owner: Identity; pem: string; client_id: string; client_secret: string };
type Repository = { id: number; full_name: string; clone_url: string; private: boolean; default_branch: string };
type Page = { repositories: Repository[]; total_count: number };
type Access = { token: string; refresh: string; expiresAt: number };
type Installation = { id: number; app_id: number; account: Identity; html_url: string; suspended_at?: string | null };
type Connection = {
  id: string;
  app: Registration;
  shared?: true;
  user?: Identity;
  visibility?: "private" | "public";
  access?: Access;
  manageUrl?: string;
};
type Flow = {
  state: string;
  deadline: number;
  organization?: string;
  authorization?: { connection: string; verifier: string };
};
export type GitHubBinding = NonNullable<typeof sandbox.$inferSelect.githubBinding>;
export type GitHubLease = { tokens: Record<string, string>; expiresAt: number; user?: Identity; reconnected?: boolean };
export type BuildAccess = { token: string; tokens?: undefined } | { token?: undefined; tokens: Record<string, string> };
type AvailableRepository = { fullName: string; url: string; private: boolean; defaultBranch: string };

const queueKey = (owner: Owner) => JSON.stringify(["github", owner.organizationId, owner.userId]);
const owned = (owner: Owner) => and(eq(table.organizationId, owner.organizationId), eq(table.userId, owner.userId));
const github = "https://github.com";
const HOMEPAGE = "https://t3cloud.dev";
const api = "https://api.github.com";
const fail = (message = "GitHub could not complete this request. Check the app installation and try again.") =>
  new T3CloudError("provider_error", message);
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const state = () => randomBytes(32).toString("base64url");
const emptyLease = (): GitHubLease => ({ tokens: {}, expiresAt: Infinity });
const listed = (repo: Omit<Repository, "id">): AvailableRepository => ({
  fullName: repo.full_name, url: repo.clone_url, private: repo.private, defaultBranch: repo.default_branch,
});

export function followGitIdentity({ id, login }: Identity) {
  const email = id + "+" + login + "@users.noreply.github.com";
  return `case "$(git config --global user.email)" in ${id}+*) ;; ""|[0-9]*+*@users.noreply.github.com) ` +
    `git config --global user.name ${shellQuote(login)} && git config --global user.email ${shellQuote(email)} ;; esac`;
}

function jwt(app: Pick<Registration, "client_id" | "pem">) {
  const now = Math.floor(Date.now() / 1000);
  const value = encoded({ alg: "RS256", typ: "JWT" }) + "." + encoded({ iss: app.client_id, iat: now - 60, exp: now + 540 });
  return value + "." + sign("RSA-SHA256", Buffer.from(value), app.pem).toString("base64url");
}

export class GitHub {
  private flows = new Map<string, Flow>();
  private queue = new KeyedQueue();
  private shared?: Promise<Registration>;

  constructor(
    private svc: Services,
    private notify: (owner: Owner) => Promise<void> = async () => {},
    private request: typeof fetch = fetch,
  ) {}

  private serial<T>(owner: Owner, task: () => Promise<T>) {
    return this.queue.run(queueKey(owner), task).catch((error) => {
      throw error instanceof T3CloudError ? error : fail();
    });
  }

  private async call<T>(path: string, token?: string, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const oauth = path === "/login/oauth/access_token";
    const response = await this.request((oauth ? github : api) + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "user-agent": "t3cloud",
        accept: "application/json",
        "content-type": "application/json",
        ...(token && { authorization: token.startsWith("Basic ") ? token : "Bearer " + token }),
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw fail("GitHub returned " + response.status + ". Check repository access or reconnect GitHub.");
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  }

  private deploymentApp(): Promise<Registration> | null {
    const config = this.svc.config.githubApp;
    if (!config) return null;
    this.shared ??= this.call<Partial<Registration>>("/app", jwt({ client_id: config.clientId, pem: config.privateKey }))
      .then(({ id, slug, owner }) => {
        if (!id || !slug || !/^[\w-]+$/.test(slug) || !owner?.id) throw fail("GitHub refused the deployment's GitHub App.");
        return { id, slug, owner, client_id: config.clientId, client_secret: config.clientSecret, pem: config.privateKey };
      })
      .catch((error) => {
        this.shared = undefined;
        throw error;
      });
    return this.shared;
  }

  private async load(owner: Owner): Promise<Connection | null> {
    const [row] = await this.svc.db.select().from(table).where(owned(owner));
    if (!row) return null;
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    const conn: Connection = JSON.parse(cipher.open(row.secret, purpose.githubAccount(owner)));
    if (!conn.shared) return conn;
    const app = await this.deploymentApp();
    return app ? { ...conn, app } : null;
  }

  private async save(owner: Owner, connection: Connection) {
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    const stored = connection.shared ? { ...connection, app: undefined } : connection;
    const secret = cipher.seal(JSON.stringify(stored), purpose.githubAccount(owner));
    await this.svc.db.insert(table).values({
      id: connection.id, organizationId: owner.organizationId, userId: owner.userId, secret,
    }).onConflictDoUpdate({ target: [table.organizationId, table.userId], set: { secret } });
  }

  async status(owner: Owner) {
    const conn = await this.load(owner);
    const app = conn?.app ?? await this.deploymentApp();
    return {
      app: app?.slug ?? null,
      login: conn?.access ? conn.user?.login ?? null : null,
      manageUrl: conn?.manageUrl ?? null,
      visibility: conn ? conn.visibility ?? "private" : this.svc.config.githubAppVisibility,
    };
  }

  private async installationToken(app: Registration, installation: number, ids: number[]) {
    const result = await this.call<{ token: string }>("/app/installations/" + installation + "/access_tokens", jwt(app),
      { repository_ids: ids, permissions: { contents: "read" } });
    if (!result.token) throw fail();
    return result.token;
  }

  private async access(owner: Owner, conn: Connection) {
    if (!conn.access) throw fail("Authorize your GitHub account first.");
    if (conn.access.expiresAt <= Date.now() + 10 * 60_000) {
      conn.access = await this.issue(conn.app, { grant_type: "refresh_token", refresh_token: conn.access.refresh });
      await this.save(owner, conn);
    }
    return conn.access;
  }

  private async installations(conn: Connection, token: string) {
    const list: Installation[] = [];
    for (let page = 1; ; page++) {
      const data = await this.call<{ installations: Installation[]; total_count: number }>(
        "/user/installations?per_page=100&page=" + page, token);
      list.push(...data.installations);
      if (data.installations.length < 100 || list.length >= data.total_count) break;
    }
    return list.filter((item) => item.app_id === conn.app.id && !item.suspended_at &&
      (conn.visibility === "public" || item.account.id === conn.app.owner.id));
  }

  private manageUrl(installations: Installation[]) {
    const url = installations.length === 1 ? installations[0].html_url : undefined;
    return url?.startsWith(github + "/") ? url : undefined;
  }

  private async catalog(owner: Owner, conn: Connection) {
    const { token } = await this.access(owner, conn);
    const installations = await this.installations(conn, token);
    const repositories = (await Promise.all(installations.map(async (installation) => {
      const path = "/user/installations/" + installation.id;
      const found: Array<Repository & { installation: number }> = [];
      for (let page = 1; ; page++) {
        const data = await this.call<Page>(path + "/repositories?per_page=100&page=" + page, token);
        for (const repo of data.repositories) found.push({ ...repo, installation: installation.id });
        if (data.repositories.length < 100 || page * 100 >= data.total_count) break;
      }
      return found;
    }))).flat();
    const url = this.manageUrl(installations);
    if (url !== conn.manageUrl) {
      conn.manageUrl = url;
      await this.save(owner, conn);
    }
    return repositories;
  }

  available(owner: Owner) {
    return this.serial(owner, async () => {
      const conn = await this.load(owner);
      if (!conn?.access) return null;
      return (await this.catalog(owner, conn)).map(listed);
    });
  }

  async availableWithToken(token: string) {
    const repositories = await this.call<Array<Omit<Repository, "id">>>("/user/repos?per_page=100&sort=pushed", token)
      .catch(() => {
        throw fail("GitHub refused the GITHUB_TOKEN credential.");
      });
    return repositories.map(listed);
  }

  private get callback() {
    return this.svc.config.publicUrl + "/github";
  }

  private async issue(app: Registration, body: object) {
    const result = await this.call<{ access_token: string; refresh_token: string; expires_in: number }>(
      "/login/oauth/access_token", undefined, { client_id: app.client_id, client_secret: app.client_secret, ...body });
    if (!result.access_token || !result.refresh_token || !(result.expires_in > 0))
      throw fail("GitHub authorization expired. Reconnect your GitHub account with expiring user tokens enabled.");
    return { token: result.access_token, refresh: result.refresh_token, expiresAt: Date.now() + result.expires_in * 1000 };
  }

  private async complete(actor: Owner, input: Request, conn: Connection | null) {
    const flow = this.flows.get(queueKey(actor));
    if (!flow || flow.state !== input.state || flow.deadline < Date.now() || !input.code || !/^[\w-]{1,512}$/.test(input.code))
      throw new T3CloudError("invalid_input", "This GitHub request expired or belongs to another account. Try again.");
    this.flows.delete(queueKey(actor));
    const auth = flow.authorization;
    if (!auth) {
      if (conn) throw fail();
      const result = await this.call<Registration>("/app-manifests/" + input.code + "/conversions", undefined, {});
      const { id, slug, owner, client_id, client_secret, pem } = result;
      if (!id || !/^[\w-]+$/.test(slug) || !owner?.id || !client_id || !client_secret || !pem) throw fail();
      if (flow.organization && owner.login.toLowerCase() !== flow.organization.toLowerCase())
        throw fail("Register the app under the selected GitHub organization.");
      const app = { id, slug, owner, client_id, client_secret, pem };
      jwt(app);
      await this.save(actor, { id: crypto.randomUUID(), app, visibility: this.svc.config.githubAppVisibility });
      return { url: github + "/apps/" + slug + "/installations/new" };
    }
    if (!conn || auth.connection !== conn.id) throw fail();
    const access = await this.issue(conn.app, {
      code: input.code, redirect_uri: this.callback, code_verifier: auth.verifier,
    });
    const { id, login } = await this.call<Identity>("/user", access.token);
    if (!id || !/^[\w-]+$/.test(login) || (conn.user && id !== conn.user.id))
      throw fail("Reconnect with the same GitHub account.");
    const installations = await this.installations(conn, access.token).catch(() => []);
    await this.save(actor, {
      id: conn.id, app: conn.app, shared: conn.shared, visibility: conn.visibility, user: { id, login }, access,
      manageUrl: this.manageUrl(installations),
    });
    return { changed: true };
  }

  async auth(actor: Actor, input: Request): Promise<OutputOf<typeof githubAuth>> {
    if (actor.via === "api-key" || actor.via === "t3") throw new T3CloudError("forbidden", "Sign in to manage GitHub.");
    const { changed, ...result } = await this.step(actor, input);
    if (changed) await this.notify(actor);
    return result;
  }

  private step(actor: Owner, input: Request): Promise<OutputOf<typeof githubAuth> & { changed?: boolean }> {
    return this.serial(actor, async () => {
      const conn = await this.load(actor);
      if (input.action === "complete") return this.complete(actor, input, conn);
      if (input.action === "disconnect") {
        this.flows.delete(queueKey(actor));
        if (conn) {
          if (conn.access) {
            const basic = Buffer.from(conn.app.client_id + ":" + conn.app.client_secret).toString("base64");
            await this.call("/applications/" + conn.app.client_id + "/grant", "Basic " + basic,
              { access_token: conn.access.token }, "DELETE").catch(() => undefined);
          }
          await this.svc.db.delete(table).where(owned(actor));
        }
        return { changed: true };
      }
      for (const [id, flow] of this.flows) if (flow.deadline < Date.now()) this.flows.delete(id);
      const flow: Flow = { state: state(), deadline: Date.now() + 10 * 60_000 };
      const shared = conn ? null : await this.deploymentApp();
      if (input.action === "register" && !shared) {
        if (conn) throw new T3CloudError("invalid_input", "GitHub is already configured.");
        const org = input.organization?.trim();
        if (org && this.svc.config.githubAppVisibility === "public")
          throw new T3CloudError("invalid_input", "Choose the account on GitHub when installing a public app.");
        if (org && !/^[a-zA-Z0-9-]{1,39}$/.test(org)) throw new T3CloudError("invalid_input", "Enter a GitHub organization name.");
        flow.organization = org;
        const path = org ? "/organizations/" + org : "";
        this.flows.set(queueKey(actor), flow);
        return {
          url: github + path + "/settings/apps/new?state=" + flow.state,
          manifest: JSON.stringify({
            name: "t3cloud " + crypto.randomUUID().slice(0, 8),
            url: HOMEPAGE,
            public: this.svc.config.githubAppVisibility === "public",
            redirect_url: this.callback,
            setup_url: this.callback,
            callback_urls: [this.callback],
            default_permissions: { contents: "write", pull_requests: "write", issues: "write", actions: "write", workflows: "write", checks: "read", statuses: "read", members: "read" },
          }),
        };
      }
      const current = conn ?? (shared && { id: crypto.randomUUID(), app: shared, shared: true as const, visibility: this.svc.config.githubAppVisibility });
      if (!current) throw new T3CloudError("not_found", "Connect GitHub first.");
      if (!conn) await this.save(actor, current);
      if (input.action === "install") return { url: github + "/apps/" + current.app.slug + "/installations/new" };
      const verifier = newVerifier();
      flow.authorization = { connection: current.id, verifier };
      this.flows.set(queueKey(actor), flow);
      const params = new URLSearchParams({
        client_id: current.app.client_id, state: flow.state, redirect_uri: this.callback, scope: "offline_access",
        code_challenge: challengeOf(verifier), code_challenge_method: "S256",
        ...(current.user && { login: current.user.login }),
      });
      return { url: github + "/login/oauth/authorize?" + params };
    });
  }

  async build(owner: Owner, settings: BuildSettings, secrets: string[]): Promise<BuildAccess | null> {
    return this.serial(owner, async () => {
      const conn = await this.load(owner);
      const names = new Set(settings.repositories.map((repo) => githubName(repo.url)).filter(Boolean));
      if (!conn?.access || !names.size) return null;
      const available = await this.catalog(owner, conn);
      const selected = available.filter((repo) => names.has(repo.full_name.toLowerCase()));
      const groups = [...Map.groupBy(selected, (repo) => repo.installation)];
      if (!groups.length) return null;
      const issued = await Promise.all(groups.map(async ([installation, group]) =>
        ({ group, token: await this.installationToken(conn.app, installation, group.map((repo) => repo.id)) })));
      secrets.push(...issued.map(({ token }) => token));
      if (issued.length === 1) return { token: issued[0]!.token };
      return { tokens: Object.fromEntries(issued.flatMap(({ group, token }) => group.map((repo) => [repo.full_name.toLowerCase(), token]))) };
    });
  }

  async tokenFor(owner: Owner) {
    const connected = await this.serial(owner, async () => {
      const conn = await this.load(owner);
      return conn?.access ? (await this.access(owner, conn)).token : null;
    });
    return connected ?? this.credentialToken(owner);
  }

  async credentialToken({ organizationId }: Pick<Owner, "organizationId">) {
    const [found] = await this.svc.db.select().from(credential)
      .where(and(eq(credential.organizationId, organizationId), eq(credential.name, "GITHUB_TOKEN")));
    if (!found) return null;
    const cipher = await this.svc.keys.cipher(organizationId);
    return cipher.open(found.value, purpose.credential("GITHUB_TOKEN"));
  }

  send(path: string, token: string | null, init: { method?: string; body?: object } = {}) {
    return this.request(api + path, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
      headers: {
        "user-agent": "t3cloud",
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(init.body && { "content-type": "application/json" }),
        ...(token && { authorization: "Bearer " + token }),
      },
      body: init.body && JSON.stringify(init.body),
    });
  }

  async bind(owner: Owner, env: Record<string, string>) {
    const conn = await this.load(owner);
    if (!conn?.access) return null;
    delete env.GITHUB_TOKEN;
    delete env.GH_TOKEN;
    return { accountId: conn.id };
  }

  async lease(owner: Owner, binding: GitHubBinding): Promise<GitHubLease> {
    return this.serial(owner, async () => {
      const conn = await this.load(owner);
      if (!conn?.access) return emptyLease();
      const { token, expiresAt } = await this.access(owner, conn);
      return { tokens: { "*": token }, expiresAt, user: conn.user, reconnected: conn.id !== binding.accountId };
    });
  }
}
