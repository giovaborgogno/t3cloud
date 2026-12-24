import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import { endpointUrl, socketUrl } from "./endpoint.ts";
import type { SandboxEndpoint } from "./provider.ts";

const T3_ANSWER_MS = 10_000;

export type T3Client = Record<string, (payload: unknown) => unknown>;

export interface Upstream {
  readonly client: T3Client;
  readonly close: () => Promise<void>;
}

export async function connectUpstream(endpoint: SandboxEndpoint, token: string, attempts = 20): Promise<Upstream> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const upstream = await openUpstream(endpoint, token);
    const probed = await Effect.runPromise(
      (upstream.client["server.probe"]!({}) as Effect.Effect<unknown, unknown>).pipe(Effect.timeout("10 seconds")),
    ).then(
      () => true,
      (error: unknown) => {
        last = error;
        return false;
      },
    );
    if (probed) return upstream;
    await upstream.close().catch(() => undefined);
    await Bun.sleep(300);
  }
  throw new Error(`could not open the sandbox's T3 socket: ${String(last)}`);
}

async function openUpstream(endpoint: SandboxEndpoint, token: string): Promise<Upstream> {
  const scope = Effect.runSync(Scope.make());
  const headers = { ...endpoint.headers, authorization: `Bearer ${token}` };
  const protocol = RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      Layer.mergeAll(
        Socket.layerWebSocket(socketUrl(endpoint, "/ws?orchestrationProtocol=2")).pipe(
          Layer.provide(
            Layer.succeed(
              Socket.WebSocketConstructor,
              (url: string) => new WebSocket(url, { headers } as never) as never,
            ),
          ),
        ),
        RpcSerialization.layerJson,
      ),
    ),
  );
  const context = await Effect.runPromise(Layer.buildWithScope(protocol, scope));
  const client = (await Effect.runPromise(
    RpcClient.make(WsRpcGroup).pipe(Effect.provide(context), Effect.provideService(Scope.Scope, scope)) as never,
  )) as T3Client;
  return {
    client,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

export async function askSandbox(url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, redirect: "manual" });
  if (response.status < 300 || response.status >= 400 || response.status === 304) return response;
  await response.body?.cancel().catch(() => undefined);
  throw new Error("The sandbox answered with a redirect, which t3cloud doesn't follow.");
}

export const askT3 = (endpoint: SandboxEndpoint) =>
  askSandbox(endpointUrl(endpoint, "/.well-known/t3/environment"), { headers: endpoint.headers, signal: AbortSignal.timeout(T3_ANSWER_MS) });

export async function untilT3Answers(endpoint: SandboxEndpoint, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const response = await askT3(endpoint).then(
      (answer) => answer,
      (error: unknown) => {
        last = String(error);
        return null;
      },
    );
    if (response?.ok) return;
    if (response) last = `HTTP ${response.status}`;
    await Bun.sleep(250);
  }
  throw new Error(`the sandbox's T3 server did not answer: ${last}`);
}
