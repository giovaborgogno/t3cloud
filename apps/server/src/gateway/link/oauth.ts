import { createHmac, timingSafeEqual } from "node:crypto";
import { mcpClientScopes, MCP_PEER_LINK_SOFTWARE_ID } from "@t3tools/contracts/auth";
import { and, eq, isNotNull } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import type { LinkAccess } from "@t3cloud/db/schema";
import { challengeOf } from "../../core/pkce.ts";
import type { Services } from "../../core/services.ts";
import { hashToken, newToken } from "../../core/usecases.ts";
import { claimPairingCode, openConnection } from "../connections.ts";
import { LINK_ACCESS } from "./limits.ts";

const CODE_TTL_MS = 60_000;
const MAX_REDIRECTS = 10;
const MAX_REDIRECT_CHARS = 512;
const MAX_NAME_CHARS = 100;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

interface Client {
  readonly name: string;
  readonly redirects: readonly string[];
}

interface ApprovedCode {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly label: string;
  readonly access: LinkAccess;
  readonly organizationId: string;
  readonly userId: string;
  readonly expiresAt: number;
}

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const refused = (error: string, description: string) => reply({ error, error_description: description }, 400);
const notApproved = (message: string) => reply({ _tag: "AuthMcpApprovalError", message }, 400);

const field = (value: unknown, name: string) => {
  const found = value && typeof value === "object" ? (value as Record<string, unknown>)[name] : undefined;
  return typeof found === "string" ? found : null;
};

const codeInPairingLink = (pasted: string) => new URLSearchParams(URL.parse(pasted)?.hash.slice(1)).get("token") ?? pasted;

function isLoopbackRedirect(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > MAX_REDIRECT_CHARS || uri.includes("#")) return false;
  const url = URL.parse(uri);
  return url !== null && url.protocol === "http:" && !url.username && !url.password && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}

export class LinkOAuth {
  private readonly codes = new Map<string, ApprovedCode>();

  constructor(
    private readonly svc: Services,
    private readonly onRevoked: (connectionId: string) => void,
  ) {}

  private signature(payload: string) {
    return createHmac("sha256", `t3cloud-link-client:${this.svc.config.masterKey ?? ""}`).update(payload).digest("base64url");
  }

  private clientId(client: Client) {
    const payload = Buffer.from(JSON.stringify({ v: 1, n: client.name, r: client.redirects })).toString("base64url");
    return `${payload}.${this.signature(payload)}`;
  }

  private client(id: string): Client | null {
    const [payload = "", signature = "", ...rest] = id.split(".");
    const given = Buffer.from(signature);
    const expected = Buffer.from(this.signature(payload));
    if (rest.length || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const { n, r } = JSON.parse(Buffer.from(payload, "base64url").toString()) as { n: string; r: string[] };
    return { name: n, redirects: r };
  }

  private isOwnResource(resource: string | null) {
    return resource === null || resource.replace(/\/+$/, "") === `${this.svc.config.publicUrl}/mcp`;
  }

  private async register(request: Request) {
    const body: unknown = await request.json().catch(() => null);
    if (field(body, "software_id") !== MCP_PEER_LINK_SOFTWARE_ID)
      return refused("invalid_client_metadata", "Only T3 Code environments can link here. Give other agents `t3cloud mcp`.");
    const redirects = (body as { redirect_uris?: unknown }).redirect_uris;
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > MAX_REDIRECTS || !redirects.every(isLoopbackRedirect))
      return refused("invalid_redirect_uri", "A link needs loopback redirect addresses.");
    const name = [...(field(body, "client_name") ?? "").trim()].slice(0, MAX_NAME_CHARS).join("") || "T3 Code";
    return reply({
      client_id: this.clientId({ name, redirects }),
      client_name: name,
      redirect_uris: redirects,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }, 201);
  }

  private async decide(request: Request) {
    const body = (await request.json().catch(() => null)) as { authorization?: unknown; decision?: unknown } | null;
    const { authorization, decision } = body ?? {};
    const clientId = field(authorization, "client_id") ?? "";
    const client = this.client(clientId);
    const redirectUri = field(authorization, "redirect_uri");
    if (!client || !redirectUri || !client.redirects.includes(redirectUri)) return notApproved("This link request is not valid. Start it again.");
    const answer = (result: Record<string, string>) => {
      const url = new URL(redirectUri);
      const state = field(authorization, "state");
      for (const [name, value] of Object.entries({ ...result, ...(state === null ? {} : { state }), iss: this.svc.config.publicUrl }))
        url.searchParams.set(name, value);
      return reply({ redirectTo: url.toString() });
    };
    const challenge = field(authorization, "code_challenge");
    if (field(authorization, "response_type") !== "code") return answer({ error: "unsupported_response_type", error_description: "Only code is supported." });
    if (!challenge || !CHALLENGE.test(challenge) || field(authorization, "code_challenge_method") !== "S256")
      return answer({ error: "invalid_request", error_description: "PKCE with S256 is required." });
    if (!this.isOwnResource(field(authorization, "resource"))) return answer({ error: "invalid_target", error_description: "That resource is not served here." });
    if (field(decision, "_tag") === "deny") return answer({ error: "access_denied", error_description: "The link was refused." });
    const access = LINK_ACCESS.find((level) => level === field(decision, "access"));
    if (field(decision, "_tag") !== "pairing-code" || !access)
      return notApproved(`Link with a pairing code. Make one at ${this.svc.config.publicUrl}/settings.`);
    const pairing = await claimPairingCode(this.svc, codeInPairingLink((field(decision, "code") ?? "").trim()));
    if (!pairing) return notApproved("That pairing code is wrong, already used or expired. Make a new one in t3cloud.");
    const code = newToken("t3cloud_lc_");
    for (const [key, entry] of this.codes) if (entry.expiresAt < Date.now()) this.codes.delete(key);
    this.codes.set(hashToken(code), {
      clientId, redirectUri, challenge, access,
      label: client.name,
      organizationId: pairing.organizationId,
      userId: pairing.userId,
      expiresAt: Date.now() + CODE_TTL_MS,
    });
    return answer({ code });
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
      !VERIFIER.test(verifier) ||
      challengeOf(verifier) !== approved.challenge
    )
      return refused("invalid_grant", "The code is wrong, already used or expired.");
    if (!this.isOwnResource(form.get("resource"))) return refused("invalid_target", "That resource is not served here.");
    const scopes = [...mcpClientScopes(approved.access)];
    const { token, expiresIn } = await openConnection(this.svc, "t3cloud_link_", {
      organizationId: approved.organizationId,
      userId: approved.userId,
      clientLabel: approved.label,
      scopes,
      linkAccess: approved.access,
    });
    return reply({ access_token: token, token_type: "Bearer", expires_in: expiresIn, scope: scopes.join(" ") });
  }

  private async revoke(request: Request) {
    const token = new URLSearchParams(await request.text()).get("token") ?? "";
    const { connection } = schema;
    const [ended] = await this.svc.db
      .update(connection)
      .set({ revokedAt: new Date() })
      .where(and(eq(connection.tokenHash, hashToken(token)), isNotNull(connection.linkAccess)))
      .returning({ id: connection.id });
    if (ended) this.onRevoked(ended.id);
    return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
  }

  async handle(request: Request, path: string): Promise<Response | null> {
    if (request.method !== "POST") return null;
    switch (path) {
      case "/oauth/mcp/register":
        return this.register(request);
      case "/oauth/mcp/decision":
        return this.decide(request);
      case "/oauth/mcp/token":
        return this.token(request);
      case "/oauth/mcp/revoke":
        return this.revoke(request);
      default:
        return null;
    }
  }
}
