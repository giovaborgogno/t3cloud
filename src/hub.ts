import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Cause from "effect/Cause";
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
import { Sandboxes } from "./sandboxes.ts";
import { wakesSandbox } from "./wake.ts";

const SHELL = "orchestration.subscribeShell";
const group: any = WsRpcGroup;
const keys = routing as Record<string, "thread" | "project" | "path" | "global">;

export function startHub(sandboxes: Sandboxes, port: number, secret: string) {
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
          const request = payload as any;
          if (tag === "vcs.removeWorktree" && Sandboxes.isSessionWorkspace(request?.path))
            return Effect.void;
          if (tag === "server.updateSettings")
            return Effect.tryPromise({
              try: () => sandboxes.updateSettings(payload),
              catch: (error) => error,
            }).pipe(Effect.orDie);
          if (
            tag === "projects.mutate" &&
            request?.type === "project.create" &&
            !sandboxes.ownerOfProject(request.projectId)
          ) {
            return Effect.tryPromise({
              try: () =>
                sandboxes
                  .createEnvironment(
                    { name: String(request.title ?? "project") },
                    { mutation: request, wait: true },
                  )
                  .then((created) => created.result),
              catch: (error) => error,
            }).pipe(Effect.orDie);
          }
          if (
            tag === "orchestration.launchThread" &&
            sandboxes.hasEnvironment(request?.projectId) &&
            !(request.threadId && sandboxes.ownerOfThread(request.threadId))
          ) {
            return Effect.tryPromise({
              try: async () => {
                const session = await sandboxes.session(request.projectId);
                if (request.threadId) sandboxes.claimThread(request.threadId, session.id);
                console.log(`[berth] ${tag} -> new session ${session.id}`);
                const client = await sandboxes.client(session.id, true);
                const launched: any = await Effect.runPromise(
                  client[tag]({
                    ...request,
                    workspaceStrategy:
                      request.workspaceStrategy?.type === "root"
                        ? {
                            type: "existing_worktree",
                            worktreePath: session.workspace,
                            ...(request.workspaceStrategy.branch
                              ? { branch: request.workspaceStrategy.branch }
                              : {}),
                          }
                        : request.workspaceStrategy,
                  }),
                ).catch(async (error) => {
                  await sandboxes.remove(session.id).catch(console.error);
                  throw error;
                });
                if (launched?.threadId) sandboxes.claimThread(launched.threadId, session.id);
                return launched;
              },
              catch: (error) => error,
            }).pipe(Effect.orDie);
          }
          const owner = ownerFor(tag, payload);
          const wake = wakesSandbox(tag, streams);
          if (owner !== Sandboxes.HOME && typeof request?.threadId === "string")
            sandboxes.claimThread(request.threadId, owner);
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
      if (request.headers["x-berth-internal"] !== secret)
        return HttpServerResponse.text("forbidden", { status: 403 });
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

  const fiber = Effect.runFork(
    Layer.launch(
      HttpRouter.serve(socketRoute as any).pipe(
        Layer.provide(NodeHttpServer.layer(createServer, { port, host: "127.0.0.1" })),
      ) as any,
    ) as any,
  );
  fiber.addObserver((exit: any) => {
    if (exit._tag === "Failure") console.error(`[berth] hub stopped: ${Cause.pretty(exit.cause)}`);
    process.exit(1);
  });
}
