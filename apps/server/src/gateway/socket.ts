import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import { RpcScopeAuthorization, WsRpcGroup } from "@t3tools/contracts/rpc";
import { withOutputWindow } from "@t3tools/shared/OutputProtocol";
import { splitLargeSocketFrames } from "@t3tools/shared/socketFrameParts";
import { withSocketHeartbeat } from "@t3tools/shared/socketHeartbeat";
import { authInvalidBody, PROTOCOL_INCOMPATIBLE, type T3Http } from "./http.ts";
import type { Gateway, GatewaySession } from "./rpc.ts";

const group = WsRpcGroup as unknown as {
  requests: Map<string, unknown>;
  toLayer: (build: Effect.Effect<Record<string, unknown>>) => Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof WsRpcGroup>>>;
};

const MAX_SLEEP_MS = 24 * 60 * 60_000;

const passThroughAuthorization = Layer.succeed(RpcScopeAuthorization)(((effect: unknown) => effect) as never);

const reject = (status: number, body: unknown) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

export function socketRoute(gateway: Gateway, http: T3Http) {
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://t3cloud");
    if (url.searchParams.get("orchestrationProtocol") !== "2")
      return reject(426, { ...PROTOCOL_INCOMPATIBLE, message: "t3cloud speaks T3 orchestration protocol 2." });
    const ticket = url.searchParams.get("wsTicket");
    const source = request.source as Request;
    let session: (GatewaySession & { readonly expiresAt: Date }) | null = null;
    if (ticket) session = http.takeTicket(ticket);
    else {
      const found = yield* Effect.promise(() => http.sessionFromBearer(source));
      session = found === "missing" ? null : found;
    }
    if (!session)
      return reject(401, authInvalidBody(ticket ? "invalid_credential" : "missing_credential"));
    const bound = session;
    const ackWindow = Math.min(4, Math.max(1, Number(url.searchParams.get("ackWindow") ?? "1") || 1));
    const splitFrames = url.searchParams.has("frameParts");
    const handlers = group.toLayer(
      Effect.sync(() => {
        const out: Record<string, unknown> = {};
        for (const tag of group.requests.keys()) out[tag] = (payload: unknown) => gateway.handle(bound, tag, payload);
        return out;
      }),
    );
    const expiresAt = session.expiresAt.getTime();
    const expired = Effect.gen(function* () {
      while (Date.now() < expiresAt) yield* Effect.sleep(Math.min(expiresAt - Date.now(), MAX_SLEEP_MS));
    });
    const revoked = yield* Deferred.make<void>();
    const unregister = http.registerSocket(bound.connectionId, () => {
      Deferred.doneUnsafe(revoked, Effect.void);
    });
    yield* Effect.addFinalizer(() => Effect.sync(unregister));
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
            value: Effect.map(request.upgrade, (socket) =>
              withSocketHeartbeat(splitFrames ? splitLargeSocketFrames(socket) : socket),
            ),
          },
        }),
      ),
      Effect.raceFirst(Effect.race(Deferred.await(revoked), expired).pipe(Effect.as(HttpServerResponse.empty()))),
    );
  }).pipe(Effect.provide(RpcSerialization.layerJson));
}
