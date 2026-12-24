import { createHash, randomBytes, randomInt } from "node:crypto";
import { and, eq, notInArray } from "drizzle-orm";
import { mcpGrant } from "@t3cloud/db/schema";
import { purpose } from "../vault/vault.ts";
import { KeyedQueue } from "./keyed-queue.ts";
import type { McpServer } from "./mcp-servers.ts";
import { challengeOf, newVerifier } from "./pkce.ts";
import { Outbound, Unreachable, secureUrl, type OutboundResponse } from "./outbound.ts";
import type { Services } from "./services.ts";

type Owner = { organizationId: string; userId: string };
type Server = Pick<McpServer, "name" | "transport">;
type Json = Record<string, unknown>;

type Grant = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  lifetime?: number;
  tokenEndpoint: string;
  clientId: string;
  issuedClientSecret?: string;
  configuredClient?: boolean;
  issuer: string;
  basicAuth?: boolean;
  url: string;
};

type Discovery = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  scopes: string[];
  basicAuth: boolean;
  namesIssuer: boolean;
};

type Pending = Pick<Grant, "clientId" | "issuedClientSecret" | "configuredClient" | "url"> & {
  discovery: Discovery;
  startedAt: number;
  state: string;
  verifier: string;
  redirectUri: string;
};

export type McpLease = Pick<Grant, "accessToken" | "expiresAt" | "tokenEndpoint" | "clientId" | "issuer" | "url"> & { readonly renewAt: number };
export type McpSignInStatus = "signed-in" | "signed-out" | "no-sign-in" | "unreachable";

export class McpSignInFailed extends Error {
  constructor(message: string, readonly noSignIn = false) {
    super(message);
  }
}

class GrantRefused extends McpSignInFailed {}

const REFRESH_MARGIN_MS = 5 * 60_000;
const MIN_LIFETIME_S = 60;
const PENDING_TTL_MS = 10 * 60_000;
const DISCOVERY_TTL_MS = 10 * 60_000;
const MAX_REMEMBERED = 500;
const OAUTH_ERRORS = new Set([
  "invalid_request", "invalid_client", "invalid_grant", "unauthorized_client", "unsupported_grant_type",
  "invalid_scope", "access_denied", "server_error", "temporarily_unavailable",
]);

const textOf = (value: unknown) => (typeof value === "string" ? value : undefined);
const same = (left: string, right: string) => left.replace(/\/$/, "") === right.replace(/\/$/, "");
const origin = (url: string) => new URL(url).origin;
const pathOf = (url: URL) => (url.pathname === "/" ? "" : url.pathname);
const random = (bytes: number) => randomBytes(bytes).toString("base64url");

function jsonOf(response: OutboundResponse): Json | null {
  try {
    const body = JSON.parse(response.text ?? "") as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Json) : null;
  } catch {
    return null;
  }
}

const httpOf = ({ transport }: Server) => (transport.type === "http" ? transport : null);
const oauthOf = (server: Server) => httpOf(server)?.oauth;
const secretOf = (server: Server) => oauthOf(server)?.clientSecret?.value || undefined;
export const grantKey = (name: string, url: string) => createHash("sha256").update(`${name}\u0000${url}`).digest("hex").slice(0, 32);

function issuerAllowed(server: Server, issuer: string) {
  const pinned = oauthOf(server)?.issuer;
  if (pinned) return same(pinned, issuer);
  return !secretOf(server) || origin(issuer) === origin(httpOf(server)!.url);
}

function tokenEndpointAllowed(server: Server, issuer: string, endpoint: string) {
  const pinned = oauthOf(server)?.tokenEndpoint;
  if (pinned) return URL.parse(pinned)?.href === endpoint;
  return !secretOf(server) || origin(endpoint) === origin(issuer);
}

function serves(server: Server, grant: Pick<Grant, "clientId" | "configuredClient" | "issuer" | "tokenEndpoint" | "url">) {
  if (grant.url !== httpOf(server)?.url || !tokenEndpointAllowed(server, grant.issuer, grant.tokenEndpoint)) return false;
  const configured = oauthOf(server);
  if (!grant.configuredClient) return !configured;
  return configured?.clientId === grant.clientId && issuerAllowed(server, grant.issuer);
}

const usable = (grant: Grant) => grant.expiresAt === undefined || grant.expiresAt > Date.now();
const renewAt = ({ expiresAt, lifetime }: Grant) =>
  expiresAt === undefined ? Infinity : expiresAt - Math.min(REFRESH_MARGIN_MS, (lifetime ?? Infinity) / 2);
const leaseOf = (grant: Grant): McpLease => {
  const { accessToken, expiresAt, tokenEndpoint, clientId, issuer, url } = grant;
  return { accessToken, expiresAt, tokenEndpoint, clientId, issuer, url, renewAt: renewAt(grant) };
};

const ownedBy = (owner: Owner) => and(eq(mcpGrant.organizationId, owner.organizationId), eq(mcpGrant.userId, owner.userId));

export class McpSignIns {
  private readonly pending = new Map<string, Pending>();
  private readonly discoveries = new Map<string, { at: number; found: Discovery | null }>();
  private readonly queue = new KeyedQueue();
  private readonly outbound: Outbound;

  constructor(
    private readonly svc: Services,
    private readonly renewed: (owner: Owner) => void,
  ) {
    this.outbound = new Outbound(svc.config.sandboxProvider === "local");
  }

  handles(server: Server) {
    const http = httpOf(server);
    const url = http && !http.url.includes("${") && secureUrl(http.url);
    return Boolean(url) && this.outbound.reaches(url as URL);
  }

  insecure(server: Server) {
    const http = httpOf(server);
    return Boolean(http) && !http!.url.includes("${") && !secureUrl(http!.url);
  }

  private keys(owner: Owner, server: Server) {
    const key = grantKey(server.name, httpOf(server)?.url ?? "");
    return { key, queue: JSON.stringify([owner.organizationId, owner.userId, key]) };
  }

  private async metadata(url: string) {
    const response = await this.outbound.request(url).catch(() => null);
    return response?.status === 200 ? jsonOf(response) : null;
  }

  private async challenged(resource: URL) {
    const response = await this.outbound.request(resource.href).catch(() => null);
    if (response?.status !== 401) return null;
    const named = /resource_metadata="([^"]+)"/i.exec(String(response.headers["www-authenticate"] ?? ""))?.[1];
    const url = named ? secureUrl(named) : null;
    return url?.origin === resource.origin ? this.metadata(url.href) : null;
  }

  private async discover(url: string) {
    const cached = this.discoveries.get(url);
    if (cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.found;
    const found = await this.lookUp(url);
    if (this.discoveries.size >= MAX_REMEMBERED) this.discoveries.delete(this.discoveries.keys().next().value!);
    this.discoveries.set(url, { at: Date.now(), found });
    return found;
  }

  private async lookUp(url: string): Promise<Discovery | null> {
    const resource = new URL(url);
    const wellKnown = `${resource.origin}/.well-known/oauth-protected-resource`;
    const about = (await this.metadata(wellKnown + pathOf(resource))) ?? (await this.metadata(wellKnown)) ?? (await this.challenged(resource));
    const named = textOf(about?.resource);
    if (named && !same(named, url)) return null;
    const servers = about?.authorization_servers;
    const issuer = secureUrl(Array.isArray(servers) && typeof servers[0] === "string" ? servers[0] : resource.origin);
    if (!issuer) return null;
    const path = pathOf(issuer);
    const auth = (await this.metadata(`${issuer.origin}/.well-known/oauth-authorization-server${path}`)) ??
      (await this.metadata(`${issuer.origin}/.well-known/openid-configuration${path}`)) ??
      (path ? await this.metadata(`${issuer.origin}${path}/.well-known/openid-configuration`) : null);
    if (!auth || !same(textOf(auth.issuer) ?? "", issuer.href)) return null;
    const endpoint = (value: unknown) => secureUrl(textOf(value) ?? "")?.href ?? null;
    const authorizationEndpoint = endpoint(auth.authorization_endpoint);
    const tokenEndpoint = endpoint(auth.token_endpoint);
    if (!authorizationEndpoint || !tokenEndpoint) return null;
    const scopes = about?.scopes_supported;
    const methods = auth.token_endpoint_auth_methods_supported;
    return {
      issuer: issuer.href,
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint: endpoint(auth.registration_endpoint),
      scopes: Array.isArray(scopes) ? scopes.filter((scope) => typeof scope === "string") : [],
      namesIssuer: auth.authorization_response_iss_parameter_supported === true,
      basicAuth: methods === undefined ||
        (Array.isArray(methods) && methods.includes("client_secret_basic") && !methods.includes("client_secret_post")),
    };
  }

  private async requestToken(server: Server, endpoint: string, form: Record<string, string>, client: { id: string; secret?: string }, basicAuth: boolean) {
    const fields = new URLSearchParams({ ...form, client_id: client.id });
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
    if (client.secret && basicAuth)
      headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`).toString("base64")}`;
    else if (client.secret) fields.set("client_secret", client.secret);
    const response = await this.outbound.request(endpoint, { method: "POST", headers, body: fields.toString() }).catch(() => {
      throw new McpSignInFailed(`Couldn't reach ${server.name}'s sign-in server.`);
    });
    const body = jsonOf(response);
    const accessToken = textOf(body?.access_token);
    if (response.status === 200 && accessToken) {
      const refreshToken = textOf(body?.refresh_token);
      const seconds = Math.max(MIN_LIFETIME_S, Number(body?.expires_in));
      return {
        accessToken,
        ...(refreshToken ? { refreshToken } : {}),
        ...(body?.expires_in !== undefined && Number.isFinite(seconds) ? { expiresAt: Date.now() + seconds * 1000, lifetime: seconds * 1000 } : {}),
      };
    }
    const sent = textOf(body?.error) ?? "";
    const code = OAUTH_ERRORS.has(sent) ? sent : "";
    if (code === "invalid_client") throw new McpSignInFailed(`${server.name} didn't accept the client. Check its client ID and secret.`);
    const message = `${server.name} didn't accept the sign-in${code ? ` (${code})` : ""}. Start again.`;
    throw code === "invalid_grant" ? new GrantRefused(message) : new McpSignInFailed(message);
  }

  private async register(server: Server, endpoint: string, redirectUri: string) {
    const response = await this.outbound.request(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "t3cloud",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    }).catch(() => {
      throw new McpSignInFailed(`Couldn't reach ${server.name}'s sign-in server.`);
    });
    const body = jsonOf(response);
    const clientId = textOf(body?.client_id);
    if (!clientId) throw new McpSignInFailed(`${server.name} didn't register t3cloud as a client.`);
    return { clientId, issuedClientSecret: textOf(body?.client_secret) };
  }

  async start(owner: Owner, server: Server) {
    const url = httpOf(server)?.url;
    if (!url || !this.handles(server)) throw new McpSignInFailed(`t3cloud can't sign in to ${server.name} at this address.`, true);
    const discovery = await this.discover(url);
    if (!discovery) throw new McpSignInFailed(`${server.name} doesn't offer an OAuth sign-in.`, true);
    const configured = oauthOf(server)?.clientId;
    if (!tokenEndpointAllowed(server, discovery.issuer, discovery.tokenEndpoint) || (configured && !issuerAllowed(server, discovery.issuer)))
      throw new McpSignInFailed(`${server.name} sends its sign-in to a server it doesn't trust. Set its OAuth issuer and token endpoint to trust them.`);
    const redirectUri = `http://127.0.0.1:${randomInt(20_000, 60_000)}/callback`;
    if (!configured && !discovery.registrationEndpoint)
      throw new McpSignInFailed(`${server.name} needs a client you register with it. Add its client ID (and secret) to the server.`);
    const client = configured
      ? { clientId: configured, configuredClient: true }
      : await this.register(server, discovery.registrationEndpoint!, redirectUri);
    const attempt: Pending = { ...client, discovery, url, redirectUri, startedAt: Date.now(), state: random(16), verifier: newVerifier() };
    const authorization = new URL(discovery.authorizationEndpoint);
    const parameters = {
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: redirectUri,
      state: attempt.state,
      code_challenge: challengeOf(attempt.verifier),
      code_challenge_method: "S256",
      resource: url,
      ...(discovery.scopes.length ? { scope: discovery.scopes.join(" ") } : {}),
      ...(/(^|\.)google\.com$/.test(authorization.hostname) ? { access_type: "offline", prompt: "consent" } : {}),
    };
    for (const [name, value] of Object.entries(parameters)) authorization.searchParams.set(name, value);
    for (const [key, { startedAt }] of this.pending) if (Date.now() - startedAt > PENDING_TTL_MS) this.pending.delete(key);
    this.pending.set(this.keys(owner, server).queue, attempt);
    return authorization.href;
  }

  started(owner: Owner, server: Server) {
    return this.pending.has(this.keys(owner, server).queue);
  }

  async complete(owner: Owner, server: Server, callbackUrl: string) {
    const { key, queue } = this.keys(owner, server);
    const attempt = this.pending.get(queue);
    const again = new McpSignInFailed(`Start the sign-in to ${server.name} again.`);
    if (!attempt || Date.now() - attempt.startedAt > PENDING_TTL_MS || !serves(server, { ...attempt, ...attempt.discovery })) throw again;
    const pasted = callbackUrl.trim();
    const callback = URL.parse(pasted.includes("://") ? pasted : `http://${pasted}`);
    if (!callback) throw new McpSignInFailed("That isn't an address. Paste the whole address from your browser.");
    if (callback.origin + callback.pathname !== attempt.redirectUri || callback.searchParams.get("state") !== attempt.state)
      throw new McpSignInFailed("That address isn't from this sign-in. Paste the address your browser went to after you approved.");
    const issuer = callback.searchParams.get("iss");
    if (issuer === null ? attempt.discovery.namesIssuer : !same(issuer, attempt.discovery.issuer))
      throw new McpSignInFailed(`A different server answered the sign-in to ${server.name}, so t3cloud stopped it.`);
    const code = callback.searchParams.get("code");
    if (!code)
      throw new McpSignInFailed(callback.searchParams.get("error") === "access_denied"
        ? `The sign-in to ${server.name} was declined.`
        : `${server.name} didn't finish the sign-in. Start again.`);
    const { discovery, clientId, configuredClient, issuedClientSecret, url } = attempt;
    const token = await this.requestToken(server, discovery.tokenEndpoint, {
      grant_type: "authorization_code", code, redirect_uri: attempt.redirectUri, code_verifier: attempt.verifier, resource: url,
    }, { id: clientId, secret: issuedClientSecret ?? (configuredClient ? secretOf(server) : undefined) }, discovery.basicAuth);
    await this.queue.run(queue, async () => {
      if (this.pending.get(queue) !== attempt) throw again;
      await this.save(owner, key, {
        ...token, clientId, url, issuer: discovery.issuer, tokenEndpoint: discovery.tokenEndpoint,
        ...(configuredClient ? { configuredClient } : {}),
        ...(issuedClientSecret ? { issuedClientSecret } : {}),
        ...(discovery.basicAuth ? { basicAuth: true } : {}),
      });
      this.pending.delete(queue);
    });
  }

  private async save(owner: Owner, key: string, grant: Grant) {
    const { organizationId, userId } = owner;
    const cipher = await this.svc.keys.cipher(organizationId);
    const secret = cipher.seal(JSON.stringify(grant), purpose.mcpGrant(owner, key));
    await this.svc.db.insert(mcpGrant).values({ organizationId, userId, key, secret })
      .onConflictDoUpdate({ target: [mcpGrant.organizationId, mcpGrant.userId, mcpGrant.key], set: { secret, updatedAt: new Date() } });
  }

  private async read(owner: Owner, server: Server) {
    const { key } = this.keys(owner, server);
    const [row] = await this.svc.db.select({ secret: mcpGrant.secret }).from(mcpGrant).where(and(ownedBy(owner), eq(mcpGrant.key, key)));
    if (!row) return null;
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    const grant = JSON.parse(cipher.open(row.secret, purpose.mcpGrant(owner, key))) as Grant;
    return serves(server, grant) ? grant : null;
  }

  async lease(owner: Owner, server: Server): Promise<McpLease | null> {
    if (!this.handles(server)) return null;
    const { key, queue } = this.keys(owner, server);
    let changed = false;
    const lease = await this.queue.run(queue, async () => {
      const grant = await this.read(owner, server);
      if (!grant) return null;
      if (renewAt(grant) > Date.now()) return leaseOf(grant);
      if (!grant.refreshToken) return usable(grant) ? leaseOf(grant) : null;
      try {
        const token = await this.requestToken(server, grant.tokenEndpoint, {
          grant_type: "refresh_token", refresh_token: grant.refreshToken, resource: grant.url,
        }, { id: grant.clientId, secret: grant.issuedClientSecret ?? (grant.configuredClient ? secretOf(server) : undefined) }, Boolean(grant.basicAuth));
        const { expiresAt: _, lifetime: __, ...kept } = grant;
        const next: Grant = { ...kept, ...token };
        await this.save(owner, key, next);
        changed = true;
        return leaseOf(next);
      } catch (error) {
        if (error instanceof McpSignInFailed && usable(grant)) return leaseOf(grant);
        if (!(error instanceof GrantRefused)) throw error;
        await this.forget(owner, key);
        return null;
      }
    });
    if (changed) this.renewed(owner);
    return lease;
  }

  async status(owner: Owner, server: Server): Promise<McpSignInStatus> {
    if (!this.handles(server)) return "no-sign-in";
    const grant = await this.read(owner, server);
    if (grant && (grant.refreshToken || usable(grant))) return "signed-in";
    const { url } = httpOf(server)!;
    if (await this.discover(url)) return "signed-out";
    return this.outbound.request(url, { method: "HEAD" }).then(() => "no-sign-in" as const, (error) => {
      if (!(error instanceof Unreachable)) throw error;
      this.discoveries.delete(url);
      return "unreachable" as const;
    });
  }

  private async forget(owner: Owner, key: string) {
    await this.svc.db.delete(mcpGrant).where(and(ownedBy(owner), eq(mcpGrant.key, key)));
  }

  async signOut(owner: Owner, server: Server) {
    const { key, queue } = this.keys(owner, server);
    this.pending.delete(queue);
    await this.queue.run(queue, () => this.forget(owner, key));
  }

  async prune(owner: Owner, servers: readonly Server[]) {
    const keys = servers.flatMap((server) => (httpOf(server) ? [this.keys(owner, server).key] : []));
    await this.svc.db.delete(mcpGrant).where(and(ownedBy(owner), keys.length ? notInArray(mcpGrant.key, keys) : undefined));
  }
}
