import { createHash, randomBytes, sign } from "node:crypto";
import { BerthError, type githubAuth, type InputOf, type OutputOf } from "@berth/contract";
import { and, eq } from "drizzle-orm";
import { githubAccount as table, type BuildSettings, type sandbox } from "@berth/db/schema";
import type { Actor, Services } from "./services.ts";

type Owner = Pick<Actor, "organizationId" | "userId">;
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
export type GitHubLease = { tokens: Record<string, string>; expiresAt: number; user?: Identity };

const key = (owner: Owner) => JSON.stringify(["github", owner.organizationId, owner.userId]);
const owned = (owner: Owner) => and(eq(table.organizationId, owner.organizationId), eq(table.userId, owner.userId));
const github = "https://github.com";
const api = "https://api.github.com";
const fail = (message = "GitHub could not complete this request. Check the app installation and try again.") =>
  new BerthError("provider_error", message);
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const state = () => randomBytes(32).toString("base64url");
const emptyLease = (): GitHubLease => ({ tokens: {}, expiresAt: Infinity });

export function githubName(url: string) {
  return /^(?:https:\/\/github\.com\/)?([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url)?.[1].toLowerCase();
}

function jwt(app: Registration) {
  const now = Math.floor(Date.now() / 1000);
  const value = encoded({ alg: "RS256", typ: "JWT" }) + "." + encoded({ iss: app.client_id, iat: now - 60, exp: now + 540 });
  return value + "." + sign("RSA-SHA256", Buffer.from(value), app.pem).toString("base64url");
}

export class GitHub {
  private flows = new Map<string, Flow>();
  private locks = new Map<string, Promise<void>>();

  constructor(private svc: Services, private request: typeof fetch = fetch) {}

  private async serial<T>(owner: Owner, task: () => Promise<T>) {
    const id = key(owner);
    const next = (this.locks.get(id) ?? Promise.resolve()).then(task);
    const settled = next.then(() => {}, () => {});
    this.locks.set(id, settled);
    try {
      return await next;
    } catch (error) {
      if (error instanceof BerthError) throw error;
      throw fail();
    } finally {
      if (this.locks.get(id) === settled) this.locks.delete(id);
    }
  }

  private async call<T>(path: string, token?: string, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const oauth = path === "/login/oauth/access_token";
    const response = await this.request((oauth ? github : api) + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "user-agent": "berth",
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

  private async load(owner: Owner): Promise<Connection | null> {
    const [row] = await this.svc.db.select().from(table).where(owned(owner));
    if (!row) return null;
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    return JSON.parse(cipher.open(row.secret, key(owner)));
  }

  private async save(owner: Owner, connection: Connection) {
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    const secret = cipher.seal(JSON.stringify(connection), key(owner));
    await this.svc.db.insert(table).values({
      id: connection.id, organizationId: owner.organizationId, userId: owner.userId, secret,
    }).onConflictDoUpdate({ target: [table.organizationId, table.userId], set: { secret } });
  }

  async status(owner: Owner) {
    const conn = await this.load(owner);
    return {
      app: conn?.app.slug ?? null,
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
    const repositories: Array<Repository & { installation: number }> = [];
    for (const installation of installations) {
      const path = "/user/installations/" + installation.id;
      for (let page = 1; ; page++) {
        const data = await this.call<Page>(path + "/repositories?per_page=100&page=" + page, token);
        for (const repo of data.repositories) repositories.push({ ...repo, installation: installation.id });
        if (data.repositories.length < 100 || page * 100 >= data.total_count) break;
      }
    }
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
      if (!conn) return null;
      if (!conn.access) return [];
      const repositories = await this.catalog(owner, conn);
      return repositories.map((repo) => ({
        fullName: repo.full_name, url: repo.clone_url, private: repo.private, defaultBranch: repo.default_branch,
      }));
    });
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
    const flow = this.flows.get(key(actor));
    if (!flow || flow.state !== input.state || flow.deadline < Date.now() || !input.code || !/^[\w-]{1,512}$/.test(input.code))
      throw new BerthError("invalid_input", "This GitHub request expired or belongs to another account. Try again.");
    this.flows.delete(key(actor));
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
      id: conn.id, app: conn.app, visibility: conn.visibility, user: { id, login }, access, manageUrl: this.manageUrl(installations),
    });
    return {};
  }

  async auth(actor: Actor, input: Request): Promise<OutputOf<typeof githubAuth>> {
    if (actor.via === "api-key" || actor.via === "t3") throw new BerthError("forbidden", "Sign in to manage GitHub.");
    return this.serial(actor, async () => {
      const conn = await this.load(actor);
      if (input.action === "complete") return this.complete(actor, input, conn);
      if (input.action === "disconnect") {
        this.flows.delete(key(actor));
        if (conn) {
          if (conn.access) {
            const basic = Buffer.from(conn.app.client_id + ":" + conn.app.client_secret).toString("base64");
            await this.call("/applications/" + conn.app.client_id + "/grant", "Basic " + basic,
              { access_token: conn.access.token }, "DELETE").catch(() => undefined);
          }
          await this.svc.db.delete(table).where(owned(actor));
        }
        return {};
      }
      for (const [id, flow] of this.flows) if (flow.deadline < Date.now()) this.flows.delete(id);
      const flow: Flow = { state: state(), deadline: Date.now() + 10 * 60_000 };
      if (input.action === "register") {
        if (conn) throw new BerthError("invalid_input", "GitHub is already configured.");
        const org = input.organization?.trim();
        if (org && this.svc.config.githubAppVisibility === "public")
          throw new BerthError("invalid_input", "Choose the account on GitHub when installing a public app.");
        if (org && !/^[a-zA-Z0-9-]{1,39}$/.test(org)) throw new BerthError("invalid_input", "Enter a GitHub organization name.");
        flow.organization = org;
        const path = org ? "/organizations/" + org : "";
        this.flows.set(key(actor), flow);
        return {
          url: github + path + "/settings/apps/new?state=" + flow.state,
          manifest: JSON.stringify({
            name: "Berth " + crypto.randomUUID().slice(0, 8),
            url: this.svc.config.publicUrl,
            public: this.svc.config.githubAppVisibility === "public",
            redirect_url: this.callback,
            setup_url: this.callback,
            callback_urls: [this.callback],
            default_permissions: { contents: "write", pull_requests: "write", issues: "write", actions: "write", checks: "read", statuses: "read" },
          }),
        };
      }
      if (!conn) throw new BerthError("not_found", "Connect GitHub first.");
      if (input.action === "install") return { url: github + "/apps/" + conn.app.slug + "/installations/new" };
      const verifier = state();
      flow.authorization = { connection: conn.id, verifier };
      this.flows.set(key(actor), flow);
      const params = new URLSearchParams({
        client_id: conn.app.client_id, state: flow.state, redirect_uri: this.callback, scope: "offline_access",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
        ...(conn.user && { login: conn.user.login }),
      });
      return { url: github + "/login/oauth/authorize?" + params };
    });
  }

  async build(owner: Owner, settings: BuildSettings, env: Record<string, string>, secrets: string[]) {
    return this.serial(owner, async () => {
      const conn = await this.load(owner);
      if (!conn) return;
      delete env.GITHUB_TOKEN;
      delete env.GH_TOKEN;
      const names = new Set(settings.repositories.map((repo) => githubName(repo.url)).filter(Boolean));
      if (!conn.access || !names.size) return;
      const available = await this.catalog(owner, conn);
      const selected = available.filter((repo) => names.has(repo.full_name.toLowerCase()));
      const groups = Map.groupBy(selected, (repo) => repo.installation);
      const tokens: Record<string, string> = {};
      for (const [installation, group] of groups) {
        const token = await this.installationToken(conn.app, installation, group.map((repo) => repo.id));
        secrets.push(token);
        if (groups.size === 1) env.GITHUB_TOKEN = token;
        else for (const repo of group) tokens[repo.full_name.toLowerCase()] = token;
      }
      if (groups.size > 1) return tokens;
    });
  }

  async bind(owner: Owner, env: Record<string, string>) {
    const conn = await this.load(owner);
    if (!conn) return null;
    delete env.GITHUB_TOKEN;
    delete env.GH_TOKEN;
    return conn.access ? { accountId: conn.id } : null;
  }

  async lease(owner: Owner, binding: GitHubBinding): Promise<GitHubLease> {
    return this.serial(owner, async () => {
      const conn = await this.load(owner);
      if (!conn?.access || conn.id !== binding.accountId) return emptyLease();
      const { token, expiresAt } = await this.access(owner, conn);
      return { tokens: { "*": token }, expiresAt, user: conn.user };
    });
  }
}
