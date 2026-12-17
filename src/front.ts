import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(import.meta.dir, "page.html"), "utf8");

export interface FrontOptions {
  readonly host: string;
  readonly port: number;
  readonly homeHttp: string;
  readonly hubPort: number;
  readonly hubSecret: string;
  readonly adminToken: string;
  readonly admin: (command: any) => Promise<unknown>;
}

interface Pipe {
  target: string;
  headers: Record<string, string>;
  pending: unknown[] | null;
  upstream?: WebSocket;
}

const forwarded = [
  "cookie",
  "authorization",
  "dpop",
  "origin",
  "user-agent",
  "sec-websocket-protocol",
];

function credentials(request: Request) {
  const headers: Record<string, string> = {};
  for (const name of forwarded) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }
  const host = request.headers.get("host");
  if (host) {
    headers.host = host;
    headers["x-forwarded-host"] = host;
  }
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) headers["x-forwarded-proto"] = proto;
  return headers;
}

function accepts(target: string, headers: Record<string, string>) {
  return new Promise<boolean>((resolve) => {
    const probe = new WebSocket(target, { headers } as any);
    const timer = setTimeout(() => {
      probe.close();
      resolve(false);
    }, 10_000);
    probe.onopen = () => {
      clearTimeout(timer);
      probe.close();
      resolve(true);
    };
    probe.onerror = () => {
      clearTimeout(timer);
      resolve(false);
    };
  });
}

function sameToken(given: string, expected: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function startFront(options: FrontOptions) {
  const homeWs = options.homeHttp.replace(/^http/, "ws");
  return Bun.serve<Pipe, never>({
    port: options.port,
    hostname: options.host,
    idleTimeout: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/berth" || url.pathname === "/berth/") {
        return new Response(page, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy":
              "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
          },
        });
      }
      if (url.pathname === "/berth/admin") {
        const given = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
        if (request.method !== "POST" || !sameToken(given, options.adminToken))
          return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
        return options.admin(await request.json()).then(
          (value) => Response.json({ ok: true, value }),
          (error) => Response.json({ ok: false, error: String(error) }, { status: 400 }),
        );
      }
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        const headers = credentials(request);
        const rpc = url.pathname === "/ws";
        if (rpc && !(await accepts(homeWs + url.pathname + url.search, headers)))
          return new Response("unauthorized", { status: 401 });
        const data: Pipe = rpc
          ? {
              target: `ws://127.0.0.1:${options.hubPort}/ws${url.search}`,
              headers: { "x-berth-internal": options.hubSecret },
              pending: [],
            }
          : { target: homeWs + url.pathname + url.search, headers, pending: [] };
        return server.upgrade(request, { data })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      }
      const headers = new Headers(request.headers);
      headers.set("x-forwarded-host", url.host);
      const response = await fetch(options.homeHttp + url.pathname + url.search, {
        method: request.method,
        headers,
        body: request.body,
        redirect: "manual",
      });
      const responseHeaders = new Headers(response.headers);
      responseHeaders.delete("content-encoding");
      responseHeaders.delete("content-length");
      return new Response(response.body, { status: response.status, headers: responseHeaders });
    },
    websocket: {
      open(socket) {
        const upstream = new WebSocket(socket.data.target, { headers: socket.data.headers } as any);
        upstream.binaryType = "arraybuffer";
        socket.data.upstream = upstream;
        upstream.onopen = () => {
          for (const message of socket.data.pending ?? []) upstream.send(message as any);
          socket.data.pending = null;
        };
        upstream.onmessage = (event) => void socket.send(event.data as any);
        upstream.onclose = () => socket.close();
        upstream.onerror = () => socket.close();
      },
      message(socket, message) {
        if (socket.data.pending) socket.data.pending.push(message);
        else socket.data.upstream?.send(message as any);
      },
      close(socket) {
        socket.data.upstream?.close();
      },
    },
  });
}
