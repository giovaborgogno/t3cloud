import { existsSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { T3CloudError } from "@t3cloud/contract";
import { apiRoutes } from "./api/router.ts";
import { CLIENT_IP_HEADER } from "./auth/auth.ts";
import { MAX_LINK_CALL_BYTES, MAX_UPLOAD_BYTES, withinBodyLimit } from "./body.ts";
import { UPLOAD_PREFIX } from "./gateway/uploads.ts";
import { socketRoute } from "./gateway/socket.ts";
import { MCP_PATH, OAUTH_ROUTES, RESOURCE_METADATA_PATH, SERVER_METADATA_PATH } from "./mcp/oauth.ts";
import { MODELS_PATH } from "./relay/providers.ts";
import type { T3Cloud } from "./server.ts";

export function httpRoutes({ config, services, auth, handlers, mcp, models, gateway, t3 }: T3Cloud) {
  const socket = socketRoute(gateway, t3);
  const t3Handler = (limit?: number) => webHandler((request) => t3.handle(request, new URL(request.url).pathname), limit);
  const handleT3 = t3Handler();
  const handleAuth = webHandler((request, address) => {
    const client = (config.clientIpHeader && request.headers.get(config.clientIpHeader)) || address;
    request.headers.delete(CLIENT_IP_HEADER);
    if (client) request.headers.set(CLIENT_IP_HEADER, client);
    return auth.handler(request);
  });
  const forbidden = new T3CloudError("forbidden", "t3cloud manages organizations itself.");
  const routes: HttpRouter.Route[] = [
    HttpRouter.route("*", "/healthz", HttpServerResponse.jsonUnsafe({ ok: true })),
    HttpRouter.route("*", "/t3cloud/sign-in-methods", HttpServerResponse.jsonUnsafe({
      google: Boolean(config.google), github: Boolean(config.github), email: config.devLogin || config.passwordLogin,
    })),
    HttpRouter.route("*", "/t3cloud/auth/organization/*", HttpServerResponse.jsonUnsafe(forbidden.toBody(), { status: forbidden.status })),
    HttpRouter.route("*", "/t3cloud/auth", handleAuth),
    HttpRouter.route("*", "/t3cloud/auth/*", handleAuth),
    ...apiRoutes(services, auth, handlers),
    HttpRouter.route("*", MCP_PATH, webHandler((request) => mcp.handle(request))),
    HttpRouter.route("*", `${MODELS_PATH}*`, longAnswerHandler((request) => models.handle(request))),
    HttpRouter.route("*", OAUTH_ROUTES, webHandler((request) => mcp.oauth.handle(request))),
    HttpRouter.route("GET", RESOURCE_METADATA_PATH, webHandler(() => mcp.oauth.resourceMetadata())),
    HttpRouter.route("GET", SERVER_METADATA_PATH, webHandler(() => mcp.oauth.serverMetadata())),
    HttpRouter.route("*", "/ws", (request) => request.method === "GET" ? socket : handleT3),
    HttpRouter.route("*", "/api", handleT3),
    HttpRouter.route("*", `${UPLOAD_PREFIX}*`, t3Handler(MAX_UPLOAD_BYTES)),
    HttpRouter.route("*", "/api/*", handleT3),
    HttpRouter.route("*", "/oauth/*", handleT3),
    HttpRouter.route("*", "/mcp", t3Handler(MAX_LINK_CALL_BYTES)),
    HttpRouter.route("*", "/.well-known/*", handleT3),
    HttpRouter.route("*", "/*", webHandler((request) => serveWeb(config.webRoot, request))),
  ];
  return HttpRouter.addAll(routes);
}

function webHandler(handle: (request: Request, address: string | undefined) => Response | Promise<Response>, limit?: number) {
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const response = yield* Effect.promise(async () => {
      const bounded = await withinBodyLimit(request.source as Request, limit);
      return bounded ? handle(bounded, Option.getOrUndefined(request.remoteAddress)) : new Response(null, { status: 413 });
    });
    return HttpServerResponse.fromWeb(response);
  });
}

function longAnswerHandler(handle: (request: Request) => Promise<Response>) {
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const source = request.source as Request;
    (request as unknown as { bunServer: Bun.Server<unknown> }).bunServer.timeout(source, 0);
    return HttpServerResponse.fromWeb(yield* Effect.promise(() => handle(source)));
  });
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

function staticFile(webRoot: string, path: string) {
  const safe = normalize(path).replace(/^(\.\.(\/|$))+/, "");
  const candidate = join(webRoot, safe);
  if (candidate.startsWith(webRoot) && existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return join(webRoot, "index.html");
}

function serveWeb(webRoot: string | null, request: Request) {
  if (!webRoot || (request.method !== "GET" && request.method !== "HEAD")) return new Response("Not found", { status: 404 });
  const file = Bun.file(staticFile(webRoot, new URL(request.url).pathname));
  const isIndex = file.name?.endsWith("index.html");
  return new Response(file, {
    headers: { ...SECURITY_HEADERS, "cache-control": isIndex ? "no-store" : "public, max-age=31536000, immutable" },
  });
}
