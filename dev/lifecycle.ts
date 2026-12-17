import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { issueHomeToken } from "../src/home.ts";
import { WsRpcGroup } from "../vendor/t3code/packages/contracts/src/rpc.ts";

const hub = process.env.BERTH_HUB ?? "127.0.0.1:43918";
const dir = process.env.BERTH_DIR ?? join(homedir(), ".berth");
const adminToken = readFileSync(join(dir, "admin.token"), "utf8").trim();
const sessionToken = await issueHomeToken(join(dir, "home"));
let failures = 0;

async function admin(command: Record<string, unknown>): Promise<any> {
  const response = await fetch(`http://${hub}/berth/admin`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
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
  const deadline = Date.now() + 180_000;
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
  Layer.provide(
    Layer.succeed(
      Socket.WebSocketConstructor,
      (target: string) =>
        new WebSocket(target, { headers: { authorization: `Bearer ${sessionToken}` } } as any),
    ),
  ),
);

const program = Effect.gen(function* () {
  const client: any = yield* RpcClient.make(WsRpcGroup);
  const run = <A>(effect: any) =>
    (effect as Effect.Effect<A, unknown>).pipe(
      Effect.timeout("60 seconds"),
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

  const asleep = yield* run<any>(
    Stream.runHead(client["subscribeVcsStatus"]({ cwd: one.workspace }) as Stream.Stream<any>).pipe(
      Effect.timeout("4 seconds"),
    ),
  );
  check(
    "a held subscription does not wake a sleeping sandbox",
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

  const cloned = yield* Effect.promise(() =>
    admin({ op: "create", name: "cloned", repo: "https://github.com/octocat/Hello-World.git" }),
  );
  const readme = yield* run<any>(
    client["projects.readFile"]({ cwd: cloned.workspace, relativePath: "README" }),
  );
  check("a sandbox starts from a cloned repository", readme.value?.contents?.includes("Hello World"), readme.error);
  yield* Effect.promise(() => admin({ op: "delete", id: cloned.id }));

  const clientProjectId = crypto.randomUUID();
  const made = yield* run<any>(
    client["projects.mutate"]({
      type: "project.create",
      commandId: crypto.randomUUID(),
      projectId: clientProjectId,
      title: "from-client",
      workspaceRoot: "/tmp/anywhere",
    }),
  );
  const fromClient = (yield* Effect.promise(() => admin({ op: "list" }))).find((entry: any) =>
    entry.id.startsWith("from-client-"),
  );
  check("a project created from the client gets its own sandbox", !made.error && Boolean(fromClient), made.error);
  const removed = yield* run<any>(
    client["projects.mutate"]({
      type: "project.delete",
      commandId: crypto.randomUUID(),
      projectId: clientProjectId,
      force: true,
    }),
  );
  yield* Effect.promise(() =>
    until("sandbox removed", async () => !(await admin({ op: "list" })).some((entry: any) => entry.id === fromClient?.id)),
  ).pipe(Effect.catchCause(() => Effect.void));
  check(
    "deleting the project from the client deletes its sandbox",
    !removed.error && !(yield* Effect.promise(() => admin({ op: "list" }))).some((entry: any) => entry.id === fromClient?.id),
    removed.error,
  );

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
