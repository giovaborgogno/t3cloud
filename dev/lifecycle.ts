import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { WsRpcGroup } from "../vendor/t3code/packages/contracts/src/rpc.ts";

const hub = process.env.BERTH_HUB ?? "127.0.0.1:43918";
let failures = 0;

async function admin(command: Record<string, unknown>): Promise<any> {
  const response = await fetch(`http://${hub}/berth/admin`, {
    method: "POST",
    body: JSON.stringify(command),
  });
  const body: any = await response.json();
  if (!body.ok) throw new Error(body.error);
  return body.value;
}

function check(label: string, pass: boolean, detail = "") {
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
}

async function until(label: string, probe: () => Promise<boolean>) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`timed out: ${label}`);
}

const statusOf = async (id: string) =>
  (await admin({ op: "list" })).find((entry: any) => entry.id === id)?.status;

const protocol = RpcClient.layerProtocolSocket().pipe(
  Layer.provide(
    Layer.mergeAll(
      Socket.layerWebSocket(`ws://${hub}/ws?orchestrationProtocol=2`),
      RpcSerialization.layerJson,
    ),
  ),
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
);

const program = Effect.gen(function* () {
  const client: any = yield* RpcClient.make(WsRpcGroup);
  const run = <A>(effect: any) =>
    (effect as Effect.Effect<A, unknown>).pipe(
      Effect.timeout("20 seconds"),
      Effect.map((value) => ({ value, error: undefined as string | undefined })),
      Effect.catchCause((cause) =>
        Effect.succeed({ value: undefined as A | undefined, error: String(cause).slice(0, 160) }),
      ),
    );
  const shell = () =>
    Stream.runHead(
      (client["orchestration.subscribeShell"]({}) as Stream.Stream<any>).pipe(
        Stream.filter((item) => item.kind === "snapshot"),
      ),
    ).pipe(Effect.map((head: any) => head.value.snapshot.projects as any[]));

  const one = yield* Effect.promise(() => admin({ op: "create", name: "one" }));
  const two = yield* Effect.promise(() => admin({ op: "create", name: "two" }));
  yield* Effect.promise(() =>
    until(
      "projects registered",
      async () => (await admin({ op: "list" })).filter((s: any) => (s.id === one.id || s.id === two.id) && s.projects === 1).length === 2,
    ),
  );

  let projects = yield* shell();
  check(
    "both sandboxes appear as projects in one environment",
    [one, two].every((s) => projects.some((p) => p.workspaceRoot === s.workspace)),
  );

  const first = yield* run<any>(
    client["projects.writeFile"]({
      cwd: one.workspace,
      relativePath: "note.txt",
      contents: "written before sleep",
    }),
  );
  check("write routed to sandbox one", !first.error, first.error);

  yield* Effect.promise(() =>
    until(
      "idle sleep",
      async () => (await statusOf(one.id)) === "stopped" && (await statusOf(two.id)) === "stopped",
    ),
  );
  check("idle sandboxes went to sleep", true);

  projects = yield* shell();
  check(
    "sleeping sandboxes still listed",
    [one, two].every((s) => projects.some((p) => p.workspaceRoot === s.workspace)),
  );

  const asleep = yield* run<any>(client["projects.listEntries"]({ cwd: one.workspace }).pipe(Effect.timeout("4 seconds")));
  check(
    "a read does not wake a sleeping sandbox",
    Boolean(asleep.error) && (yield* Effect.promise(() => statusOf(one.id))) === "stopped",
    asleep.error,
  );

  const started = Date.now();
  const second = yield* run<any>(
    client["projects.writeFile"]({
      cwd: one.workspace,
      relativePath: "after.txt",
      contents: "written on wake",
    }),
  );
  check(
    "a write wakes the sandbox",
    !second.error,
    second.error ?? `${Date.now() - started} ms including wake`,
  );
  check(
    "only the targeted sandbox woke",
    (yield* Effect.promise(() => statusOf(two.id))) === "stopped",
  );

  const kept = yield* run<any>(
    client["projects.readFile"]({ cwd: one.workspace, relativePath: "note.txt" }),
  );
  check("disk survived the sleep", kept.value?.contents === "written before sleep", kept.error);

  yield* Effect.promise(() => admin({ op: "delete", id: one.id }));
  yield* Effect.promise(() => admin({ op: "delete", id: two.id }));
  projects = yield* shell();
  check(
    "deleted sandboxes leave the environment",
    ![one, two].some((s) => projects.some((p) => p.workspaceRoot === s.workspace)),
  );
}).pipe(Effect.scoped, Effect.provide(protocol));

Effect.runPromise(program as any).then(
  () => process.exit(failures === 0 ? 0 : 1),
  (error) => {
    console.error("FAIL", String(error).slice(0, 1500));
    process.exit(1);
  },
);
