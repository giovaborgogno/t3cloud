import { isLoopback } from "@t3cloud/contract";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import { strictConfig } from "effect/http/FindMyWay";
import { makeHandlers, type Handlers } from "./api/handlers.ts";
import { makeAuth, type Auth } from "./auth/auth.ts";
import { MAX_UPLOAD_BYTES } from "./body.ts";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { Config } from "./config.ts";
import { migrateDatabase, openDatabase } from "@t3cloud/db";
import { ProjectClones } from "./core/clones.ts";
import { Fleet } from "./core/fleet.ts";
import { Keys } from "./core/keys.ts";
import { PhoneNotifications } from "./core/notifications.ts";
import { Approvals } from "./core/approvals.ts";
import type { Services } from "./core/services.ts";
import { ShellHub } from "./core/shell.ts";
import { UseCases } from "./core/usecases.ts";
import { AgentSetup } from "./gateway/agent-setup.ts";
import { T3Http } from "./gateway/http.ts";
import { Forge } from "./gateway/forge.ts";
import { LinkServer } from "./gateway/link/server.ts";
import { Gateway } from "./gateway/rpc.ts";
import { httpRoutes } from "./http.ts";
import { AgentOAuth } from "./mcp/oauth.ts";
import { McpServer } from "./mcp/server.ts";
import type { ModelOrigins } from "./relay/providers.ts";
import { ModelRelay } from "./relay/relay.ts";
import { sandboxGate, type GateEntries } from "./sandbox/gate.ts";
import { databaseImages } from "./sandbox/image-store.ts";
import { localSandboxes } from "./sandbox/local.ts";
import { SANDBOX_ENTRIES } from "./sandbox/providers.ts";
import { Vault } from "./vault/vault.ts";

export interface T3Cloud {
  readonly config: Config;
  readonly services: Services;
  readonly auth: Auth;
  readonly fleet: Fleet;
  readonly usecases: UseCases;
  readonly gateway: Gateway;
  readonly notifications: PhoneNotifications;
  readonly t3: T3Http;
  readonly handlers: Handlers;
  readonly mcp: McpServer;
  readonly models: ModelRelay;
  readonly finishLaunches: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

function localBinPath() {
  const t3 = Bun.resolveSync("t3/package.json", import.meta.dir);
  const bin = join(dirname(t3), "..", ".bin");
  if (!existsSync(join(bin, "t3"))) throw new Error(`the pinned t3 is not installed at ${bin}; run bun install`);
  return bin;
}

function sandboxesFor(config: Config): GateEntries {
  return config.sandboxProvider === "local"
    ? { local: localSandboxes({ base: config.localSandboxBase, binPath: localBinPath() }) }
    : SANDBOX_ENTRIES;
}

export async function createT3Cloud(config: Config, modelOrigins?: ModelOrigins): Promise<T3Cloud> {
  if (config.sandboxProvider === "local" && !isLoopback(config.publicUrl))
    throw new Error(
      "T3CLOUD_SANDBOX=local runs every setup script and terminal on this machine, so it only starts when T3CLOUD_URL is localhost.",
    );
  if (config.sandboxProvider !== "local" && SANDBOX_PROVIDERS[config.sandboxProvider].operatorOnly && config.signup === "open")
    throw new Error(
      `T3CLOUD_SANDBOX=${config.sandboxProvider} runs every thread in a container on this machine, so it needs T3CLOUD_SIGNUP=closed.`,
    );
  if (config.devLogin && !isLoopback(config.publicUrl))
    throw new Error(
      "T3CLOUD_DEV_LOGIN=1 lets anyone register an unverified email and password, so it only starts when T3CLOUD_URL is localhost. Turn it off and use GitHub or Google sign-in.",
    );
  if (config.passwordLogin && (config.signup === "open" || config.allowedEmails.length === 0))
    throw new Error(
      "T3CLOUD_PASSWORD_LOGIN=1 lets the addresses in T3CLOUD_ALLOWED_EMAILS create an account with a password, so it needs that list and T3CLOUD_SIGNUP=closed.",
    );
  const vault = new Vault(config.masterKey);
  const db = openDatabase(config.databaseUrl);
  await migrateDatabase(db);
  const keys = new Keys(db, vault);
  const provider = sandboxGate(sandboxesFor(config), databaseImages(db));
  const services: Services = { config, db, vault, keys, provider };
  const shells = new ShellHub();
  const fleet = new Fleet(services, shells);
  const usecases = new UseCases(services, fleet);
  const auth = makeAuth(config, db, { onUserCreated: (user) => usecases.provisionOrganization(user).then(() => undefined) });
  const approvals = new Approvals();
  const gateway = new Gateway(services, fleet, new ProjectClones(services, fleet, usecases), new Forge(services, fleet), approvals);
  const notifications = new PhoneNotifications(services, fleet);
  const handlers = makeHandlers(services, auth, usecases, new AgentSetup(services, fleet, usecases, gateway), notifications);
  const mcp = new McpServer(services, auth, fleet, approvals, handlers, new AgentOAuth(services, auth));
  const links = new LinkServer(services, fleet, gateway, (id) => t3.closeConnection(id));
  const t3 = new T3Http(services, fleet, gateway, links);
  usecases.onConnectionRevoked = (id) => t3.closeConnection(id);
  await Promise.all([gateway.schedules.load(), notifications.load()]);
  await fleet.boot();
  await Promise.all([gateway.schedules.start(), notifications.start()]);
  void usecases.buildAfterRestart().catch((error) => console.error("[t3cloud] could not check the builds after a restart", error));

  return {
    config,
    services,
    auth,
    fleet,
    usecases,
    gateway,
    notifications,
    t3,
    handlers,
    mcp,
    models: new ModelRelay(services, modelOrigins),
    finishLaunches: async () => {
      gateway.schedules.stop();
      await fleet.finishLaunches();
    },
    stop: async () => {
      gateway.schedules.stop();
      await notifications.stop();
      await links.stop();
      await gateway.attachments.stop();
      await fleet.stop();
      await db.$client.close();
    },
  };
}

const IDLE_TIMEOUT_S = 255;

export const listenAddress = (config: Config) => (config.devLogin || config.sandboxProvider === "local" ? "127.0.0.1" : "0.0.0.0");

export function serve(t3cloud: T3Cloud, port: number, hostname = listenAddress(t3cloud.config), idleTimeout = IDLE_TIMEOUT_S) {
  const app = HttpRouter.serve(httpRoutes(t3cloud), {
    routerConfig: { ...strictConfig, maxParamLength: 1024 },
    disableLogger: true,
    disableListenLog: true,
  }).pipe(Layer.provide(BunHttpServer.layer({
    port, hostname, idleTimeout, maxRequestBodySize: MAX_UPLOAD_BYTES,
  })));
  return Effect.runFork(Layer.launch(app));
}
