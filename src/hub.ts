import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import * as Socket from "effect/socket/Socket";
import { withSocketHeartbeat } from "../vendor/t3code/apps/server/src/socketHeartbeat.ts";
import { withOutputWindow } from "../vendor/t3code/apps/server/src/terminal/OutputProtocol.ts";
import { RpcScopeAuthorization, WsRpcGroup } from "../vendor/t3code/packages/contracts/src/rpc.ts";
import { splitLargeSocketFrames } from "../vendor/t3code/packages/shared/src/socketFrameParts.ts";
import routing from "../routing/methods.json";

interface Upstream {
  readonly id: string;
  readonly url: string;
  readonly token: string;
}

const upstreams: ReadonlyArray<Upstream> = JSON.parse(process.env.BERTH_UPSTREAMS ?? "[]");
const port = Number(process.env.BERTH_PORT ?? "43918");
if (upstreams.length === 0) throw new Error("BERTH_UPSTREAMS must list at least one T3 server");

const SHELL = "orchestration.subscribeShell";
const group: any = WsRpcGroup;
const keys = routing as Record<string, "thread" | "project" | "path" | "global">;

const threadOwner = new Map<string, string>();
const projectOwner = new Map<string, string>();
const rootOwner = new Map<string, string>();
let placement = 0;

const upstreamProtocol = (upstream: Upstream) =>
  RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      Layer.mergeAll(
        Socket.layerWebSocket(`${upstream.url}/ws?orchestrationProtocol=2`).pipe(
          Layer.provide(
            Layer.succeed(
              Socket.WebSocketConstructor,
              (url: string) =>
                new WebSocket(url, {
                  headers: { authorization: `Bearer ${upstream.token}` },
                } as any),
            ),
          ),
        ),
        RpcSerialization.layerJson,
      ),
    ),
  );

function ownerFor(tag: string, payload: any): string {
  const key = keys[tag] ?? "global";
  const threadId = payload?.threadId;
  const projectId = payload?.projectId;
  if (key === "thread" && threadId && threadOwner.has(threadId)) return threadOwner.get(threadId)!;
  if (projectId && projectOwner.has(projectId)) return projectOwner.get(projectId)!;
  if (tag === "projects.mutate" && payload?.type === "project.create" && projectId) {
    const chosen = upstreams[placement++ % upstreams.length]!.id;
    projectOwner.set(projectId, chosen);
    return chosen;
  }
  const path = payload?.cwd ?? payload?.workspaceRoot ?? payload?.path;
  if (typeof path === "string") {
    for (const [root, owner] of rootOwner) if (path === root || path.startsWith(`${root}/`)) return owner;
  }
  return upstreams[0]!.id;
}

function learn(owner: string, item: any) {
  if (item.kind === "snapshot") {
    for (const project of item.snapshot.projects) {
      projectOwner.set(project.id, owner);
      rootOwner.set(project.workspaceRoot, owner);
    }
    for (const thread of [...item.snapshot.threads, ...item.snapshot.archivedThreads])
      threadOwner.set(thread.id, owner);
  }
  if (item.kind === "project.updated") {
    projectOwner.set(item.project.id, owner);
    rootOwner.set(item.project.workspaceRoot, owner);
  }
  if (item.thread?.id) threadOwner.set(item.thread.id, owner);
}

function mergedShell(clients: Map<string, any>) {
  const snapshots = new Map<string, any>();
  const synchronized = new Set<string>();
  let sequence = 0;
  let announced = false;
  const combined = () => {
    const all = [...snapshots.values()];
    return {
      ...all[0],
      snapshot: {
        ...all[0].snapshot,
        snapshotSequence: sequence,
        threads: all.flatMap((s) => s.snapshot.threads),
        archivedThreads: all.flatMap((s) => s.snapshot.archivedThreads),
        projects: all.flatMap((s) => s.snapshot.projects),
      },
    };
  };
  const streams = [...clients].map(([owner, client]) =>
    (client[SHELL]({}) as Stream.Stream<any>).pipe(Stream.map((item) => ({ owner, item }))),
  );
  return Stream.mergeAll(streams, { concurrency: "unbounded" }).pipe(
    Stream.flatMap(({ owner, item }) => {
      learn(owner, item);
      const out: any[] = [];
      if (item.kind === "snapshot") {
        snapshots.set(owner, item);
        if (snapshots.size === clients.size) out.push(combined());
      } else if (item.kind === "synchronized") {
        synchronized.add(owner);
        if (synchronized.size === clients.size && !announced) {
          announced = true;
          out.push({ kind: "synchronized" });
        }
      } else if (item.kind === "cursor" || item.kind === "snapshot-required") {
        return Stream.empty;
      } else {
        out.push("sequence" in item ? { ...item, sequence: ++sequence } : item);
      }
      return Stream.fromIterable(out);
    }),
  );
}

const handlers = group.toLayer(
  Effect.gen(function* () {
    const clients = new Map<string, any>();
    for (const upstream of upstreams) {
      const context = yield* Layer.build(upstreamProtocol(upstream));
      clients.set(upstream.id, yield* RpcClient.make(WsRpcGroup).pipe(Effect.provide(context)));
    }
    const out: Record<string, unknown> = {};
    for (const tag of group.requests.keys() as Iterable<string>) {
      out[tag] = (payload: unknown) => {
        if (tag === SHELL) return mergedShell(clients);
        const owner = ownerFor(tag, payload);
        console.log(`[hub] ${tag} -> ${owner}`);
        return clients.get(owner)[tag](payload);
      };
    }
    return out;
  }),
);

const passThroughAuthorization = Layer.succeed(RpcScopeAuthorization)(
  ((effect: unknown) => effect) as any,
);

const route = HttpRouter.add(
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

console.log(
  `[hub] ${group.requests.size} methods, upstreams: ${upstreams.map((u) => u.id).join(", ")}`,
);
NodeRuntime.runMain(
  Layer.launch(
    HttpRouter.serve(route as any).pipe(
      Layer.provide(NodeHttpServer.layer(createServer, { port, host: "127.0.0.1" })),
    ) as any,
  ) as any,
);
