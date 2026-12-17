import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import { withSocketHeartbeat } from "../vendor/t3code/apps/server/src/socketHeartbeat.ts";
import { withOutputWindow } from "../vendor/t3code/apps/server/src/terminal/OutputProtocol.ts";
import { RpcScopeAuthorization, WsRpcGroup } from "../vendor/t3code/packages/contracts/src/rpc.ts";
import { splitLargeSocketFrames } from "../vendor/t3code/packages/shared/src/socketFrameParts.ts";
import routing from "../routing/methods.json";
import { dockerDriver } from "./drivers/docker.ts";
import { Sandboxes } from "./sandboxes.ts";
import { wakesSandbox } from "./wake.ts";

const port = Number(process.env.BERTH_PORT ?? "43918");
const homeHttp = process.env.BERTH_HOME_HTTP ?? "http://127.0.0.1:43921";
const homeToken = process.env.BERTH_HOME_TOKEN ?? "";
if (!homeToken)
  throw new Error("BERTH_HOME_TOKEN must hold a session token for the home T3 server");

const SHELL = "orchestration.subscribeShell";
const group: any = WsRpcGroup;
const keys = routing as Record<string, "thread" | "project" | "path" | "global">;

const sandboxes = new Sandboxes(
  dockerDriver(process.env.BERTH_IMAGE ?? "berth-sandbox:dev"),
  { http: homeHttp, ws: homeHttp.replace(/^http/, "ws"), token: homeToken },
  process.env.BERTH_STATE ?? ".run/state.json",
  Number(process.env.BERTH_IDLE_MS ?? "300000"),
);

function ownerFor(tag: string, payload: any): string {
  const key = keys[tag] ?? "global";
  if (key === "global") return Sandboxes.HOME;
  const byThread = payload?.threadId && sandboxes.ownerOfThread(payload.threadId);
  if (byThread) return byThread;
  const byProject = payload?.projectId && sandboxes.ownerOfProject(payload.projectId);
  if (byProject) return byProject;
  const path = payload?.cwd ?? payload?.workspaceRoot ?? payload?.path;
  return (typeof path === "string" && sandboxes.ownerOfPath(path)) || Sandboxes.HOME;
}

function attached(owner: string, tag: string, payload: unknown): Stream.Stream<any, any> {
  return Stream.unwrap(
    Effect.promise(() => sandboxes.whenRunning(owner)).pipe(
      Effect.map((client) =>
        Stream.concat(
          (client[tag](payload) as Stream.Stream<any, any>).pipe(
            Stream.catch((error) =>
              sandboxes.statusOf(owner) === "running" ? Stream.fail(error) : Stream.empty,
            ),
          ),
          Stream.suspend(() => {
            const status = sandboxes.statusOf(owner);
            return status === undefined || status === "running"
              ? Stream.empty
              : attached(owner, tag, payload);
          }),
        ),
      ),
    ),
  );
}

const handlers = group.toLayer(
  Effect.sync(() => {
    const out: Record<string, unknown> = {};
    for (const [tag, rpc] of group.requests as Map<string, any>) {
      const streams = RpcSchema.isStreamSchema(rpc.successSchema);
      out[tag] = (payload: unknown) => {
        if (tag === SHELL) return sandboxes.shell();
        const owner = ownerFor(tag, payload);
        const wake = wakesSandbox(tag);
        if (owner !== Sandboxes.HOME)
          console.log(`[berth] ${tag} -> ${owner}${wake ? " (wakes)" : ""}`);
        if (streams && !wake) return attached(owner, tag, payload);
        const client = Effect.tryPromise({
          try: () => (wake ? sandboxes.client(owner, true) : sandboxes.whenRunning(owner)),
          catch: (error) => error,
        }).pipe(Effect.orDie);
        return streams
          ? Stream.unwrap(Effect.map(client, (ready) => ready[tag](payload)))
          : Effect.flatMap(client, (ready) => ready[tag](payload));
      };
    }
    return out;
  }),
);

const passThroughAuthorization = Layer.succeed(RpcScopeAuthorization)(
  ((effect: unknown) => effect) as any,
);

const socketRoute = HttpRouter.add(
  "GET",
  "/ws",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const query = new URL(request.url, "http://hub").searchParams;
    const ackWindow = Number(query.get("ackWindow") ?? "1") || 1;
    const splitFrames = query.has("frameParts");
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    yield* RpcServer.make(WsRpcGroup).pipe(
      Effect.provide(yield* Layer.build(handlers)),
      Effect.provide(passThroughAuthorization),
      Effect.provideService(RpcServer.Protocol, withOutputWindow(protocol, { ackWindow })),
      Effect.forkScoped,
    );
    return yield* httpEffect.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        Object.create(request, {
          upgrade: {
            value: Effect.map(request.upgrade, (socket: any) =>
              withSocketHeartbeat(splitFrames ? splitLargeSocketFrames(socket) : socket),
            ),
          },
        }),
      ),
    );
  }).pipe(Effect.provide(RpcSerialization.layerJson)) as any,
);

async function admin(command: any) {
  if (command.op === "list") return sandboxes.list();
  if (command.op === "create") return sandboxes.create(String(command.name ?? "sandbox"));
  if (command.op === "sleep") return sandboxes.suspend(command.id).then(() => sandboxes.list());
  if (command.op === "wake") return sandboxes.resume(command.id).then(() => sandboxes.list());
  if (command.op === "delete") return sandboxes.remove(command.id).then(() => sandboxes.list());
  throw new Error(`unknown op ${command.op}`);
}

const adminRoute = HttpRouter.add(
  "POST",
  "/berth/admin",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const command = yield* request.json;
    const result = yield* Effect.promise(() =>
      admin(command).then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error: String(error) }),
      ),
    );
    return HttpServerResponse.jsonUnsafe(result, { status: result.ok ? 200 : 400 });
  }) as any,
);

await sandboxes.boot();
console.log(`[berth] hub on 127.0.0.1:${port}, ${group.requests.size} methods, home ${homeHttp}`);
NodeRuntime.runMain(
  Layer.launch(
    HttpRouter.serve(Layer.mergeAll(socketRoute as any, adminRoute as any) as any).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { port, host: "127.0.0.1" })),
    ) as any,
  ) as any,
);
