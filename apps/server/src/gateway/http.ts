import { and, eq, gt, isNull } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import { hashToken, newToken } from "../core/usecases.ts";
import type { Fleet } from "../core/fleet.ts";
import type { Services } from "../core/services.ts";
import { endpointUrl } from "../sandbox/endpoint.ts";
import { askSandbox } from "../sandbox/upstream.ts";
import { unwrapAssetPath } from "./assets.ts";
import { descriptor } from "./descriptor.ts";
import type { Gateway, GatewaySession } from "./rpc.ts";

const ACCESS_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;
const TICKET_TTL_MS = 5 * 60_000;

const GRANTED_SCOPES = [
  "orchestration:read",
  "orchestration:operate",
  "terminal:read",
  "terminal:operate",
  "source-control:write",
  "filesystem:read",
  "filesystem:write",
  "preview:operate",
  "diagnostics:read",
  "settings:write",
  "providers:manage",
] as const;

const LEGACY_SCOPES = new Set(["orchestration:read", "orchestration:operate", "terminal:operate", "filesystem:write"]);

export const T3_AUTH = {
  policy: "remote-reachable",
  bootstrapMethods: ["one-time-token"],
  sessionMethods: ["bearer-access-token"],
  sessionCookieName: "t3_session",
};

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers":
    "authorization, b3, traceparent, content-type, content-encoding, dpop, if-none-match, if-modified-since, x-t3-orchestration-protocol",
  "access-control-expose-headers": "etag",
  "access-control-max-age": "600",
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store", ...headers } });

export const authInvalidBody = (reason: "missing_credential" | "invalid_credential") =>
  ({ _tag: "EnvironmentAuthInvalidError", code: "auth_invalid", reason, traceId: "unavailable" });

export const PROTOCOL_INCOMPATIBLE = { code: "orchestration_protocol_incompatible", orchestrationProtocolVersion: 2 };

const authInvalid = (reason: "missing_credential" | "invalid_credential") => json(authInvalidBody(reason), 401);

const notFound = () => json({ _tag: "EnvironmentRouteNotFoundError", code: "not_found", traceId: "unavailable" }, 404);

const forbidden = (message: string) =>
  json({ _tag: "EnvironmentOperationForbiddenError", code: "operation_forbidden", reason: message, traceId: "unavailable" }, 403);

interface Ticket {
  readonly session: GatewaySession & { readonly expiresAt: Date };
  readonly expiresAt: number;
}

const MAX_OPEN_TICKETS = 20;
const THREAD_ROUTE_TIMEOUT_MS = 60_000;
const MAX_THREAD_ROUTE_BYTES = 64 * 1024 * 1024;

async function readCapped(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Bun.concatArrayBuffers(chunks);
}

export class T3Http {
  private readonly tickets = new Map<string, Ticket>();
  private readonly sockets = new Map<string, Set<() => void>>();

  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
    private readonly gateway: Gateway,
  ) {}

  async sessionFromBearer(request: Request): Promise<(GatewaySession & { expiresAt: Date }) | "missing" | null> {
    const header = request.headers.get("authorization");
    if (!header) return "missing";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) return null;
    return this.sessionFromToken(match[1]!);
  }

  async sessionFromToken(token: string): Promise<(GatewaySession & { expiresAt: Date }) | null> {
    const { connection, member } = schema;
    const [row] = await this.svc.db
      .select({
        id: connection.id,
        userId: connection.userId,
        organizationId: connection.organizationId,
        lastSeenAt: connection.lastSeenAt,
        expiresAt: connection.expiresAt,
      })
      .from(connection)
      .innerJoin(member, and(eq(member.userId, connection.userId), eq(member.organizationId, connection.organizationId)))
      .where(and(eq(connection.tokenHash, hashToken(token)), isNull(connection.revokedAt), gt(connection.expiresAt, new Date())));
    if (!row) return null;
    if (!row.lastSeenAt || Date.now() - row.lastSeenAt.getTime() > 60_000)
      await this.svc.db.update(connection).set({ lastSeenAt: new Date() }).where(eq(connection.id, row.id));
    return { userId: row.userId, organizationId: row.organizationId, connectionId: row.id, expiresAt: row.expiresAt };
  }

  private async requireSession(request: Request, checkProtocol = false) {
    if (checkProtocol && request.headers.get("x-t3-orchestration-protocol") !== "2") return json(PROTOCOL_INCOMPATIBLE, 426);
    const session = await this.sessionFromBearer(request);
    if (session === "missing") return authInvalid("missing_credential");
    if (!session) return authInvalid("invalid_credential");
    return session;
  }

  takeTicket(ticket: string) {
    const found = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!found || found.expiresAt < Date.now()) return null;
    return found.session;
  }

  registerSocket(connectionId: string, close: () => void) {
    const set = this.sockets.get(connectionId) ?? new Set();
    set.add(close);
    this.sockets.set(connectionId, set);
    return () => {
      set.delete(close);
      if (!set.size) this.sockets.delete(connectionId);
    };
  }

  closeConnection(connectionId: string) {
    for (const close of this.sockets.get(connectionId) ?? []) close();
    this.sockets.delete(connectionId);
    for (const [ticket, entry] of this.tickets) if (entry.session.connectionId === connectionId) this.tickets.delete(ticket);
  }

  private async exchange(request: Request) {
    const form = new URLSearchParams(await request.text());
    if (
      form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:token-exchange" ||
      form.get("subject_token_type") !== "urn:t3:params:oauth:token-type:environment-bootstrap"
    )
      return json({ error: "unsupported_grant_type" }, 400);
    const code = form.get("subject_token") ?? "";
    if (!code) return authInvalid("invalid_credential");
    const claimed = await this.svc.db
      .update(schema.pairingToken)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(schema.pairingToken.tokenHash, hashToken(code)),
          isNull(schema.pairingToken.usedAt),
          gt(schema.pairingToken.expiresAt, new Date()),
        ),
      )
      .returning();
    const pairing = claimed[0];
    if (!pairing) return authInvalid("invalid_credential");
    const token = newToken("t3cloud_t3_");
    const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_MS);
    await this.svc.db.insert(schema.connection).values({
      organizationId: pairing.organizationId,
      userId: pairing.userId,
      clientLabel: (form.get("client_label") ?? "T3 Code").slice(0, 120),
      clientDeviceType: (form.get("client_device_type") ?? "unknown").slice(0, 40),
      tokenHash: hashToken(token),
      scopes: [...GRANTED_SCOPES],
      expiresAt,
    });
    return json({
      access_token: token,
      issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
      token_type: "Bearer",
      expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
      scope: GRANTED_SCOPES.join(" "),
    });
  }

  private async session(request: Request) {
    const session = await this.sessionFromBearer(request);
    if (!session || session === "missing") return json({ authenticated: false, auth: T3_AUTH });
    return json({
      authenticated: true,
      auth: T3_AUTH,
      scopes: GRANTED_SCOPES.filter((scope) => LEGACY_SCOPES.has(scope)),
      permissions: [...GRANTED_SCOPES],
      sessionMethod: "bearer-access-token",
      sessionId: session.connectionId,
      expiresAt: session.expiresAt.toISOString(),
    });
  }

  private async ticket(request: Request) {
    const session = await this.requireSession(request);
    if (session instanceof Response) return session;
    let open = 0;
    for (const [ticket, entry] of this.tickets) {
      if (entry.expiresAt < Date.now()) this.tickets.delete(ticket);
      else if (entry.session.connectionId === session.connectionId) open++;
    }
    if (open >= MAX_OPEN_TICKETS) return json({ code: "too_many_tickets" }, 429);
    const ticket = newToken("wst_");
    const expiresAt = Date.now() + TICKET_TTL_MS;
    this.tickets.set(ticket, {
      session: { userId: session.userId, organizationId: session.organizationId, connectionId: session.connectionId, expiresAt: session.expiresAt },
      expiresAt,
    });
    return json({ ticket, expiresAt: new Date(expiresAt).toISOString() });
  }

  private async threadRoute(request: Request, threadId: string, rest: string) {
    const session = await this.requireSession(request, true);
    if (session instanceof Response) return session;
    const own = await this.gateway.ownThread(session, threadId);
    if (!own) return notFound();
    const { endpoint, token } = await this.fleet.endpointFor(threadId);
    const search = new URL(request.url).search;
    const upstream = await askSandbox(endpointUrl(endpoint, `/api/orchestration/threads/${encodeURIComponent(threadId)}${rest}${search}`), {
      headers: {
        ...endpoint.headers,
        authorization: `Bearer ${token}`,
        "x-t3-orchestration-protocol": "2",
        accept: "application/json",
      },
      signal: AbortSignal.timeout(THREAD_ROUTE_TIMEOUT_MS),
    });
    const body = await readCapped(upstream, MAX_THREAD_ROUTE_BYTES);
    if (body === null) return json({ code: "too_large" }, 502);
    return new Response(body, {
      status: upstream.status,
      headers: { ...CORS, "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
    });
  }

  private async asset(request: Request, path: string) {
    const target = unwrapAssetPath(this.svc.config.masterKey ?? "", path);
    if (!target) return notFound();
    const [row] = await this.svc.db.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.id, target.threadId));
    if (!row) return notFound();
    const { endpoint } = await this.fleet.endpointFor(target.threadId);
    const forwarded: Record<string, string> = { ...endpoint.headers };
    for (const name of ["range", "if-none-match", "if-modified-since"]) {
      const value = request.headers.get(name);
      if (value) forwarded[name] = value;
    }
    const upstream = await askSandbox(endpointUrl(endpoint, target.upstreamPath), {
      method: request.method,
      headers: forwarded,
      signal: AbortSignal.timeout(THREAD_ROUTE_TIMEOUT_MS),
    });
    const headers = new Headers();
    for (const name of [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "cache-control",
      "etag",
      "last-modified",
      "content-disposition",
    ]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set("x-content-type-options", "nosniff");
    headers.set("content-security-policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers });
  }

  private async shell(request: Request) {
    const session = await this.requireSession(request, true);
    if (session instanceof Response) return session;
    return json(await this.gateway.shellSnapshot(session, false));
  }

  async handle(request: Request, path: string): Promise<Response> {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      if (path === "/.well-known/t3/environment" && request.method === "GET") return json(descriptor(this.svc.config));
      if (path === "/oauth/token" && request.method === "POST") return await this.exchange(request);
      if (path === "/api/auth/session" && request.method === "GET") return await this.session(request);
      if ((path === "/api/auth/websocket-ticket/rpc" || path === "/api/auth/websocket-ticket") && request.method === "POST")
        return await this.ticket(request);
      if (path === "/api/auth/clients/revoke") return forbidden("Manage T3 connections in t3cloud's settings.");
      if (path === "/api/orchestration/shell" && request.method === "GET") return await this.shell(request);
      if (path.startsWith("/api/assets/") && (request.method === "GET" || request.method === "HEAD")) return await this.asset(request, path);
      const thread = /^\/api\/orchestration\/threads\/([A-Za-z0-9_-]{1,80})(\/bounded|\/history|\/transcript)?$/.exec(path);
      if (thread && request.method === "GET") return await this.threadRoute(request, thread[1]!, thread[2] ?? "");
      return notFound();
    } catch (error) {
      console.error("[t3cloud] T3 route failed", path, error);
      return json({ _tag: "EnvironmentInternalError", code: "internal", traceId: "unavailable" }, 500);
    }
  }
}
