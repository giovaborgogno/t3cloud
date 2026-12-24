import { T3CloudError } from "@t3cloud/contract";
import { refuseCrossSite } from "../api/router.ts";
import type { Auth } from "../auth/auth.ts";
import { isLoopbackRedirect, OAuthClients } from "../core/oauth-clients.ts";
import { challengeOf } from "../core/pkce.ts";
import type { Services } from "../core/services.ts";
import { hashToken, newToken } from "../core/usecases.ts";

const CODE_TTL_MS = 60_000;
const MAX_KEY_NAME_CHARS = 32;
const APP_SCHEMES = new Set(["cursor:", "vscode:", "vscode-insiders:"]);
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

export const MCP_PATH = "/t3cloud/mcp";
const OAUTH_PATH = "/t3cloud/oauth";
const ISSUER_PATH = "/t3cloud";
export const RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`;
export const SERVER_METADATA_PATH = `/.well-known/oauth-authorization-server${ISSUER_PATH}`;
export const OAUTH_ROUTES = `${OAUTH_PATH}/*`;

interface ApprovedCode {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly name: string;
  readonly userId: string;
  readonly expiresAt: number;
}

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const refused = (error: string, description: string) => reply({ error, error_description: description }, 400);
const invalid = (message: string) => reply(new T3CloudError("invalid_input", message).toBody(), 400);

const allowsRedirect = (uri: string) => {
  const url = URL.parse(uri);
  return url !== null && !url.username && !url.password && (url.protocol === "https:" || APP_SCHEMES.has(url.protocol) || isLoopbackRedirect(uri));
};

function destinationOf(redirectUri: string) {
  const url = new URL(redirectUri);
  if (isLoopbackRedirect(redirectUri)) return "an app on this computer";
  return url.protocol === "https:" ? url.host : `the ${url.protocol.slice(0, -1)} app`;
}

export class AgentOAuth {
  private readonly codes = new Map<string, ApprovedCode>();
  private readonly clients: OAuthClients;

  constructor(
    private readonly svc: Services,
    private readonly auth: Auth,
  ) {
    this.clients = new OAuthClients("t3cloud-agent-client", svc.config.masterKey, allowsRedirect);
  }

  private at(path: string) {
    return `${this.svc.config.publicUrl}${path}`;
  }

  challenge() {
    return `Bearer resource_metadata="${this.at(RESOURCE_METADATA_PATH)}"`;
  }

  resourceMetadata() {
    return reply({ resource: this.at(MCP_PATH), authorization_servers: [this.at(ISSUER_PATH)], bearer_methods_supported: ["header"] });
  }

  serverMetadata() {
    return reply({
      issuer: this.at(ISSUER_PATH),
      authorization_endpoint: this.at("/connect-agent"),
      token_endpoint: this.at(`${OAUTH_PATH}/token`),
      registration_endpoint: this.at(`${OAUTH_PATH}/register`),
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
    });
  }

  private async register(request: Request) {
    const body = (await request.json().catch(() => null)) as { client_name?: unknown; redirect_uris?: unknown } | null;
    const registered = this.clients.register(body?.client_name, body?.redirect_uris, "MCP client");
    if (!registered) return refused("invalid_redirect_uri", "Use an https address, a loopback address or a known editor's address.");
    return reply({
      client_id: registered.id,
      client_name: registered.client.name,
      redirect_uris: registered.client.redirects,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }, 201);
  }

  private clientFor(clientId: unknown, redirectUri: unknown) {
    if (typeof clientId !== "string" || typeof redirectUri !== "string") return null;
    const client = this.clients.read(clientId);
    return client?.redirects.includes(redirectUri) ? client : null;
  }

  private describe(request: Request) {
    const query = new URL(request.url).searchParams;
    const redirectUri = query.get("redirect_uri");
    const client = this.clientFor(query.get("client_id"), redirectUri);
    if (!client) return invalid("This request is not valid. Start the connection again from your agent.");
    return reply({ name: client.name, destination: destinationOf(redirectUri!) });
  }

  private async decide(request: Request) {
    if (request.headers.has("authorization") || request.headers.has("x-api-key") || !request.headers.has("cookie"))
      throw new T3CloudError("unauthenticated", "Only a person signed in to t3cloud in a browser can approve this.");
    refuseCrossSite(request, this.svc.config.publicUrl);
    const session = await this.auth.api.getSession({ headers: request.headers }).catch(() => null);
    if (!session) throw new T3CloudError("unauthenticated", "Sign in to t3cloud first.");
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const client = this.clientFor(body.client_id, body.redirect_uri);
    if (!client) return invalid("This request is not valid. Start the connection again from your agent.");
    const answer = (result: Record<string, string>) => {
      const url = new URL(String(body.redirect_uri));
      for (const [name, value] of Object.entries({ ...result, ...(typeof body.state === "string" ? { state: body.state } : {}), iss: this.at(ISSUER_PATH) }))
        url.searchParams.set(name, value);
      return reply({ redirectTo: url.toString() });
    };
    if (body.response_type !== "code") return answer({ error: "unsupported_response_type" });
    if (typeof body.code_challenge !== "string" || !CHALLENGE.test(body.code_challenge) || body.code_challenge_method !== "S256")
      return answer({ error: "invalid_request", error_description: "PKCE with S256 is required." });
    if (!this.isOwnResource(body.resource)) return answer({ error: "invalid_target" });
    if (body.approve !== true) return answer({ error: "access_denied" });
    const code = newToken("t3cloud_ac_");
    for (const [key, entry] of this.codes) if (entry.expiresAt < Date.now()) this.codes.delete(key);
    this.codes.set(hashToken(code), {
      clientId: String(body.client_id), redirectUri: String(body.redirect_uri), challenge: body.code_challenge,
      name: client.name, userId: session.user.id, expiresAt: Date.now() + CODE_TTL_MS,
    });
    return answer({ code });
  }

  private isOwnResource(resource: unknown) {
    return resource === undefined || resource === null || (typeof resource === "string" && resource.replace(/\/+$/, "") === this.at(MCP_PATH));
  }

  private async token(request: Request) {
    const form = new URLSearchParams(await request.text());
    const key = hashToken(form.get("code") ?? "");
    const approved = this.codes.get(key);
    this.codes.delete(key);
    if (form.get("grant_type") !== "authorization_code") return refused("unsupported_grant_type", "Only authorization_code is supported.");
    const verifier = form.get("code_verifier") ?? "";
    if (
      !approved || approved.expiresAt < Date.now() ||
      approved.clientId !== form.get("client_id") ||
      approved.redirectUri !== form.get("redirect_uri") ||
      !VERIFIER.test(verifier) || challengeOf(verifier) !== approved.challenge
    )
      return refused("invalid_grant", "The code is wrong, already used or expired.");
    if (!this.isOwnResource(form.get("resource"))) return refused("invalid_target", "That resource is not served here.");
    const name = [...approved.name].slice(0, MAX_KEY_NAME_CHARS).join("").trim();
    const created = await this.auth.api.createApiKey({ body: { name, userId: approved.userId } });
    return reply({ access_token: created.key, token_type: "Bearer" });
  }

  async handle(request: Request): Promise<Response> {
    const route = `${request.method} ${new URL(request.url).pathname.slice(OAUTH_PATH.length)}`;
    try {
      switch (route) {
        case "POST /register": return await this.register(request);
        case "GET /client": return this.describe(request);
        case "POST /decision": return await this.decide(request);
        case "POST /token": return await this.token(request);
        default: return new Response(null, { status: 404 });
      }
    } catch (error) {
      if (error instanceof T3CloudError) return reply(error.toBody(), error.status);
      throw error;
    }
  }
}
