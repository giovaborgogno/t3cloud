import { eq } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import { readCapped } from "../body.ts";
import { newToken } from "../core/usecases.ts";
import type { Fleet } from "../core/fleet.ts";
import type { Services } from "../core/services.ts";
import { endpointUrl } from "../sandbox/endpoint.ts";
import { askSandbox } from "../sandbox/upstream.ts";
import { ASSET_SAFETY, unwrapAssetPath } from "./assets.ts";
import { claimPairingCode, clientSession, openConnection, type ConnectionSession } from "./connections.ts";
import { descriptor } from "./descriptor.ts";
import type { LinkServer } from "./link/server.ts";
import type { Gateway } from "./rpc.ts";
import { UPLOAD_PREFIX } from "./uploads.ts";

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
  readonly session: ConnectionSession;
  readonly expiresAt: number;
}

const THREAD_ROUTE = /^\/api\/orchestration\/threads\/((?:[\w:.~!*'()-]|%(?!00)[0-9a-f]{2}){1,400})(\/bounded|\/history|\/transcript)?$/i;
const MAX_OPEN_TICKETS = 20;
const THREAD_ROUTE_TIMEOUT_MS = 60_000;
const MAX_THREAD_ROUTE_BYTES = 64 * 1024 * 1024;

export class T3Http {
  private readonly tickets = new Map<string, Ticket>();
  private readonly sockets = new Map<string, Set<() => void>>();

  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
    private readonly gateway: Gateway,
    private readonly links: LinkServer,
  ) {}

  async sessionFromBearer(request: Request): Promise<ConnectionSession | "missing" | null> {
    const header = request.headers.get("authorization");
    if (!header) return "missing";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) return null;
    return clientSession(this.svc, match[1]!);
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
    this.links.forget(connectionId);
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
    const pairing = await claimPairingCode(this.svc, form.get("subject_token") ?? "");
    if (!pairing) return authInvalid("invalid_credential");
    const { token, expiresIn } = await openConnection(this.svc, "t3cloud_t3_", {
      organizationId: pairing.organizationId,
      userId: pairing.userId,
      clientLabel: (form.get("client_label") ?? "T3 Code").slice(0, 120),
      clientDeviceType: (form.get("client_device_type") ?? "unknown").slice(0, 40),
      scopes: [...GRANTED_SCOPES],
    });
    return json({
      access_token: token,
      issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
      token_type: "Bearer",
      expires_in: expiresIn,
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
    const own = await this.gateway.reachThread(session, threadId);
    if (!own) return notFound();
    const saved = own.isInner ? null : await this.gateway.threadBodyAsleep(threadId, rest);
    if (saved) return json(saved);
    const { endpoint, token } = await this.fleet.endpointFor(own.sandboxThreadId);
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

  private async upload(request: Request, token: string) {
    const { attachments } = this.gateway;
    const response = await (attachments.expects(token) ? attachments : this.links).receive(request, token);
    for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
    return response;
  }

  private async asset(request: Request, path: string) {
    const held = await this.gateway.attachments.serve(path);
    if (held) return held;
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
    for (const [name, value] of Object.entries(ASSET_SAFETY)) headers.set(name, value);
    return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers });
  }

  private async shell(request: Request) {
    const session = await this.requireSession(request, true);
    if (session instanceof Response) return session;
    return json(await this.gateway.shellSnapshot(session, false));
  }

  private async pullRequestDiff(request: Request) {
    const session = await this.requireSession(request);
    if (session instanceof Response) return session;
    const { status, body } = await this.gateway.forge.diff(session, await request.json().catch(() => null));
    return json(body, status);
  }

  async handle(request: Request, path: string): Promise<Response> {
    if (request.method === "OPTIONS" && path !== "/mcp") return new Response(null, { status: 204, headers: CORS });
    try {
      if (path === "/mcp") return await this.links.call(request);
      if (path === "/.well-known/t3/environment" && request.method === "GET") return json(descriptor(this.svc.config));
      if (path === "/oauth/token" && request.method === "POST") return await this.exchange(request);
      if (path === "/api/auth/session" && request.method === "GET") return await this.session(request);
      if ((path === "/api/auth/websocket-ticket/rpc" || path === "/api/auth/websocket-ticket") && request.method === "POST")
        return await this.ticket(request);
      if (path === "/api/auth/clients/revoke") return forbidden("Manage T3 connections in t3cloud's settings.");
      if (path === "/api/orchestration/shell" && request.method === "GET") return await this.shell(request);
      if (path === "/api/pull-requests/diff" && request.method === "POST") return await this.pullRequestDiff(request);
      if (path.startsWith(UPLOAD_PREFIX) && request.method === "POST") return await this.upload(request, path.slice(UPLOAD_PREFIX.length));
      if (path.startsWith("/api/assets/") && (request.method === "GET" || request.method === "HEAD")) return await this.asset(request, path);
      const thread = THREAD_ROUTE.exec(path);
      if (thread && request.method === "GET") return await this.threadRoute(request, decodeURIComponent(thread[1]!), thread[2] ?? "");
      const linked = await this.links.handle(request, path);
      if (linked) return linked;
      return notFound();
    } catch (error) {
      console.error("[t3cloud] T3 route failed", path, error);
      return json({ _tag: "EnvironmentInternalError", code: "internal", traceId: "unavailable" }, 500);
    }
  }
}
