import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { issueHomeToken } from "../src/home.ts";
import { WsRpcGroup } from "../vendor/t3code/packages/contracts/src/rpc.ts";

const [baseDir, method, payload = "{}"] = process.argv.slice(2);
if (!baseDir || !method) throw new Error("usage: bun run dev/rpc.ts <home base dir> <method> [json payload]");
const hub = process.env.BERTH_HUB ?? "127.0.0.1:43918";
const token = await issueHomeToken(baseDir);
const protocol = RpcClient.layerProtocolSocket().pipe(
  Layer.provide(
    Layer.mergeAll(Socket.layerWebSocket(`ws://${hub}/ws?orchestrationProtocol=2`), RpcSerialization.layerJson),
  ),
  Layer.provide(
    Layer.succeed(
      Socket.WebSocketConstructor,
      (target: string) => new WebSocket(target, { headers: { authorization: `Bearer ${token}` } } as any),
    ),
  ),
);
const result = await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const client: any = yield* RpcClient.make(WsRpcGroup);
      return yield* client[method](JSON.parse(payload));
    }).pipe(Effect.provide(protocol)),
  ) as any,
);
console.log(JSON.stringify(result).slice(0, 400));
process.exit(0);
