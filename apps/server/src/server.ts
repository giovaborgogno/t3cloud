import { existsSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { makeApi } from "./api/router.ts";
import { makeAuth, type Auth } from "./auth/auth.ts";
import type { Config } from "./config.ts";
import { migrateDatabase, openDatabase } from "./db/client.ts";
import { Fleet } from "./core/fleet.ts";
import { Keys } from "./core/keys.ts";
import type { Services } from "./core/services.ts";
import { ShellHub } from "./core/shell.ts";
import { UseCases } from "./core/usecases.ts";
import { T3Http, isT3Path } from "./gateway/http.ts";
import { Gateway } from "./gateway/rpc.ts";
import { socketRoute } from "./gateway/socket.ts";
import { e2bProvider } from "./sandbox/e2b.ts";
import { localProvider } from "./sandbox/local.ts";
import { Vault } from "./vault/vault.ts";

export interface Berth {
  readonly config: Config;
  readonly services: Services;
  readonly auth: Auth;
  readonly fleet: Fleet;
  readonly usecases: UseCases;
  readonly gateway: Gateway;
  readonly t3: T3Http;
  readonly fetch: (request: Request) => Promise<Response>;
  readonly stop: () => Promise<void>;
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

export function isLoopback(url: string) {
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
}

function localBinPath() {
  const t3 = Bun.resolveSync("t3/package.json", import.meta.dir);
  const bin = join(dirname(t3), "..", ".bin");
  if (!existsSync(join(bin, "t3"))) throw new Error(`the pinned t3 is not installed at ${bin}; run bun install`);
  return bin;
}

export async function createBerth(config: Config): Promise<Berth> {
  if (config.sandboxProvider === "local" && !isLoopback(config.publicUrl))
    throw new Error(
      "BERTH_SANDBOX=local runs every setup script and terminal on this machine, so it only starts when BERTH_URL is localhost.",
    );
  const vault = new Vault(config.masterKey);
  const db = openDatabase(config.databaseUrl);
  await migrateDatabase(db);
  const keys = new Keys(db, vault);
  const provider =
    config.sandboxProvider === "local"
      ? localProvider({ base: config.localSandboxBase, binPath: localBinPath() })
      : e2bProvider();
  const services: Services = { config, db, vault, keys, provider };
  const shells = new ShellHub();
  const fleet = new Fleet(services, shells);
  const usecases = new UseCases(services, fleet);
  const auth = makeAuth(config, db, { onUserCreated: (user) => usecases.provisionOrganization(user).then(() => undefined) });
  const gateway = new Gateway(services, fleet);
  const t3 = new T3Http(services, fleet, gateway);
  usecases.onConnectionRevoked = (id) => t3.closeConnection(id);
  const api = makeApi(services, auth, usecases);
  await fleet.boot();

  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/berth/auth/organization/"))
      return Response.json({ error: { code: "forbidden", message: "berth manages organizations itself.", retryable: false } }, { status: 403 });
    if (path.startsWith("/berth/auth/") || path === "/berth/auth") return auth.handler(request);
    if (path.startsWith("/berth/v1/")) return api(request, path.slice("/berth/v1".length));
    if (isT3Path(path)) return t3.handle(request, path);
    if (path === "/healthz") return Response.json({ ok: true });
    if (path === "/berth/sign-in-methods")
      return Response.json({ google: Boolean(config.google), github: Boolean(config.github), email: config.devLogin });
    if (config.webRoot && (request.method === "GET" || request.method === "HEAD")) {
      const file = Bun.file(staticFile(config.webRoot, path));
      const isIndex = file.name?.endsWith("index.html");
      return new Response(file, {
        headers: { ...SECURITY_HEADERS, "cache-control": isIndex ? "no-store" : "public, max-age=31536000, immutable" },
      });
    }
    return new Response("Not found", { status: 404 });
  };

  return {
    config,
    services,
    auth,
    fleet,
    usecases,
    gateway,
    t3,
    fetch,
    stop: async () => {
      await fleet.stop();
      await db.$client.close();
    },
  };
}

export function serve(berth: Berth, port: number, hostname = "0.0.0.0") {
  const ws = HttpRouter.add("GET", "/ws", socketRoute(berth.gateway, berth.t3) as never);
  const rest = HttpRouter.add(
    "*",
    "/*",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const response = yield* Effect.promise(() => berth.fetch(request.source as Request));
      return HttpServerResponse.fromWeb(response);
    }),
  );
  const app = HttpRouter.serve(Layer.mergeAll(ws, rest) as never, { disableLogger: true, disableListenLog: true }).pipe(
    Layer.provide(BunHttpServer.layer({ port, hostname, idleTimeout: 0 })),
  );
  return Effect.runFork(Layer.launch(app as never) as Effect.Effect<never>);
}
