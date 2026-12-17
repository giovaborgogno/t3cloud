import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { WsRpcGroup } from "../vendor/t3code/packages/contracts/src/rpc.ts";

const url = process.env.BERTH_URL ?? "ws://127.0.0.1:43918";
const token = process.env.BERTH_TOKEN ?? "";
const create = process.argv.slice(2);

const protocol = RpcClient.layerProtocolSocket().pipe(
  Layer.provide(
    Layer.mergeAll(
      Socket.layerWebSocket(`${url}/ws?orchestrationProtocol=2`).pipe(
        Layer.provide(
          Layer.succeed(
            Socket.WebSocketConstructor,
            (target: string) =>
              new WebSocket(target, { headers: { authorization: `Bearer ${token}` } } as any),
          ),
        ),
      ),
      RpcSerialization.layerJson,
    ),
  ),
);

const program = Effect.gen(function* () {
  const client: any = yield* RpcClient.make(WsRpcGroup);
  for (const workspaceRoot of create) {
    const project: any = yield* client["projects.mutate"]({
      type: "project.create",
      commandId: crypto.randomUUID(),
      projectId: crypto.randomUUID(),
      title: workspaceRoot.split("/").at(-1),
      workspaceRoot,
    });
    console.log("created", project.title ?? project.id, "at", workspaceRoot);
  }
  const config: any = yield* client["server.getConfig"]({});
  console.log(
    "server",
    config.environment.serverVersion,
    "protocol",
    config.environment.orchestrationProtocolVersion,
  );
  const first: any = yield* Stream.runHead(
    (client["orchestration.subscribeShell"]({}) as Stream.Stream<any>).pipe(
      Stream.filter((item) => item.kind === "snapshot"),
    ),
  );
  const projects = first.value.snapshot.projects;
  console.log(
    "projects in shell:",
    projects.map((p: any) => `${p.title} (${p.workspaceRoot})`),
  );
  for (const project of projects) {
    const listing: any = yield* client["projects.listEntries"]({
      projectId: project.id,
      cwd: project.workspaceRoot,
    }).pipe(
      Effect.catch((error: unknown) => Effect.succeed({ error: String(error).slice(0, 200) })),
    );
    const names = (listing.entries ?? []).map((e: any) => e.path ?? e.name);
    console.log(`  ${project.title}:`, listing.error ?? names);
  }
}).pipe(Effect.scoped, Effect.provide(protocol), Effect.timeout("30 seconds"));

Effect.runPromise(program as any).then(
  () => process.exit(0),
  (error) => {
    console.error("FAIL", String(error).slice(0, 1500));
    process.exit(1);
  },
);
