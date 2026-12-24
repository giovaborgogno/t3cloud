export interface Seen {
  readonly plane: "api" | "envd";
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string>;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export interface FakeSandbox {
  readonly id: string;
  readonly metadata: Record<string, string>;
  readonly network: unknown;
  state: "running" | "paused";
}

const API_HEADERS = ["x-api-key"];
const ENVD_HEADERS = ["x-access-token", "authorization", "e2b-sandbox-id", "e2b-sandbox-port", "connect-timeout-ms", "keepalive-ping-interval"];

function envelope(message: unknown, flags = 0) {
  const payload = new TextEncoder().encode(JSON.stringify(message));
  const out = new Uint8Array(5 + payload.byteLength);
  out[0] = flags;
  new DataView(out.buffer).setUint32(1, payload.byteLength);
  out.set(payload, 5);
  return out;
}

const base64 = (text: string) => Buffer.from(text).toString("base64");

async function bodyOf(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (type.startsWith("multipart/form-data")) {
    const form = await request.formData();
    return Promise.all([...form.entries()].map(async ([field, value]: [string, string | File]) =>
      typeof value === "string" ? { field, value } : { field, file: value.name, text: await value.text() }));
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.byteLength) return null;
  if (type.startsWith("application/connect+json")) return JSON.parse(new TextDecoder().decode(bytes.subarray(5)));
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export interface FakeE2BOptions {
  readonly envdVersion?: string;
  readonly limits?: { cpus: number; memoryMb: number; diskMb: number };
}

export function startFakeE2B(options: FakeE2BOptions = {}) {
  const limits = options.limits ?? { cpus: 8, memoryMb: 8192, diskMb: 25600 };
  const seen: Seen[] = [];
  const sandboxes = new Map<string, FakeSandbox>();
  const templates = new Set<string>();
  const failures: Array<{ match: string; status: number; body: unknown; times: number }> = [];
  const dropped: string[] = [];
  let made = 0;

  const record = async (plane: Seen["plane"], request: Request) => {
    const url = new URL(request.url);
    const kept = plane === "api" ? API_HEADERS : ENVD_HEADERS;
    const entry: Seen = {
      plane,
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries([...url.searchParams].sort(([a], [b]) => a.localeCompare(b))),
      headers: Object.fromEntries(kept.flatMap((name) => {
        const value = request.headers.get(name);
        return value === null ? [] : [[name, value]];
      })),
      body: await bodyOf(request),
    };
    seen.push(entry);
    const failure = failures.find((candidate) => candidate.times > 0 && `${entry.method} ${entry.path}`.includes(candidate.match));
    if (!failure) return { entry, refused: null };
    failure.times--;
    return { entry, refused: Response.json(failure.body, { status: failure.status }) };
  };

  const connection = (id: string) => ({
    sandboxID: id,
    templateID: "tpl",
    clientID: "client",
    envdVersion: options.envdVersion ?? "0.6.0",
    envdAccessToken: `envd-${id}`,
    trafficAccessToken: `traffic-${id}`,
    domain: null,
  });
  const refuse = (status: number, message: string) => Response.json({ code: status, message }, { status });

  const api = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { entry, refused } = await record("api", request);
      if (refused) return refused;
      const { method, path } = entry;
      const body = (entry.body ?? {}) as Record<string, unknown>;
      if (method === "POST" && path === "/v2/sandboxes") {
        const id = `sbx${++made}`;
        sandboxes.set(id, { id, metadata: (body.metadata ?? {}) as Record<string, string>, network: body.network, state: "running" });
        return Response.json(connection(id), { status: 201 });
      }
      if (method === "GET" && path === "/v2/sandboxes") {
        const all = [...sandboxes.values()].map((sandbox) => ({
          sandboxID: sandbox.id, templateID: "tpl", clientID: "client", metadata: sandbox.metadata, state: sandbox.state,
          startedAt: "2026-12-01T00:00:00Z", endAt: "2026-12-01T01:00:00Z", cpuCount: 2, memoryMB: 512, diskSizeMB: 1024, envdVersion: "0.6.0",
        }));
        const from = Number(entry.query.nextToken ?? 0);
        const headers: Record<string, string> = from + 2 < all.length ? { "x-next-token": String(from + 2) } : {};
        return Response.json(all.slice(from, from + 2), { headers });
      }
      const sandbox = /^\/(?:v2\/)?sandboxes\/([^/]+)(\/[a-z]+)?$/.exec(path);
      if (sandbox) {
        const found = sandboxes.get(sandbox[1]!);
        if (!found) return refuse(404, `sandbox "${sandbox[1]}" not found`);
        if (sandbox[2] === "/connect") {
          found.state = "running";
          return Response.json(connection(found.id));
        }
        if (sandbox[2] === "/timeout") return new Response(null, { status: 204 });
        if (sandbox[2] === "/pause") {
          if (found.state === "paused") return refuse(409, "sandbox is already paused");
          found.state = "paused";
          return new Response(null, { status: 204 });
        }
        if (sandbox[2] === "/snapshots") return Response.json({ snapshotID: `snap-${found.id}`, names: [] }, { status: 201 });
        if (method === "DELETE") {
          sandboxes.delete(found.id);
          return new Response(null, { status: 204 });
        }
        return Response.json({
          ...connection(found.id), metadata: found.metadata, state: found.state, startedAt: "2026-12-01T00:00:00Z",
          endAt: "2026-12-01T01:00:00Z", cpuCount: 2, memoryMB: 512, diskSizeMB: 1024,
        });
      }
      const alias = /^\/templates\/aliases\/(.+)$/.exec(path);
      if (alias) return templates.has(decodeURIComponent(alias[1]!)) ? Response.json({ templateID: "tpl", public: false }) : refuse(404, "alias not found");
      if (method === "POST" && path === "/v3/templates") {
        const { cpuCount = 2, memoryMB = 512, minFreeDiskMb = 0 } = body as Record<string, number>;
        if (cpuCount > limits.cpus) return refuse(400, `CPU count can't be higher than ${limits.cpus} (if you need to increase this limit, please contact support)`);
        if (memoryMB > limits.memoryMb) return refuse(400, `Memory can't be higher than ${limits.memoryMb} MiB (if you need to increase this limit, please contact support)`);
        if (minFreeDiskMb > limits.diskMb) return refuse(400, `Minimum free disk can't be higher than ${limits.diskMb} MiB (if you need to increase this limit, please contact support)`);
        templates.add(String(body.name));
        return Response.json({ templateID: "tpl", buildID: "bld", public: false, aliases: [], names: [], tags: [] }, { status: 202 });
      }
      if (method === "POST" && path === "/v2/templates/tpl/builds/bld") return new Response(null, { status: 202 });
      if (path === "/templates/tpl/builds/bld/status") {
        const fresh = entry.query.logsOffset === "0" || entry.query.logsOffset === undefined;
        return Response.json({
          templateID: "tpl", buildID: "bld", status: fresh ? "building" : "ready", logs: [],
          logEntries: fresh ? [{ timestamp: "2026-12-01T00:00:00Z", level: "info", message: "step one" }] : [],
        });
      }
      if (method === "DELETE" && path.startsWith("/templates/")) return new Response(null, { status: 204 });
      return refuse(501, `the fake has no ${method} ${path}`);
    },
  });

  const envd = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(request) {
      const { entry, refused } = await record("envd", request);
      if (refused) return refused;
      if (entry.path === "/health") return new Response(null, { status: 204 });
      if (entry.path === "/files") return Response.json([{ name: "file", path: entry.query.path ?? "", type: "file" }]);
      if (entry.path === "/process.Process/SendSignal") return Response.json({});
      if (entry.path !== "/process.Process/Start") return refuse(501, `the fake has no ${entry.path}`);
      const command = (entry.body as { process: { args: string[] } }).process.args.at(-1) ?? "";
      const timeout = Number(entry.headers["connect-timeout-ms"] ?? 0);
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(envelope({ event: { start: { pid: 41 } } }));
          for (const [, name, text] of command.matchAll(/(stdout|stderr):(\S+)/g))
            controller.enqueue(envelope({ event: { data: { [name!]: base64(`${text}\n`) } } }));
          if (command.includes("split-utf8")) {
            const bytes = Buffer.from("ñ");
            for (const byte of bytes) controller.enqueue(envelope({ event: { data: { stdout: Buffer.from([byte]).toString("base64") } } }));
          }
          if (command.includes("drop")) {
            controller.close();
            return;
          }
          if (command.includes("hang")) {
            await Bun.sleep(timeout || 5_000);
            try {
              controller.enqueue(envelope({ error: { code: "deadline_exceeded", message: "context deadline exceeded" } }, 2));
              controller.close();
            } catch {}
            return;
          }
          const code = Number(/exit (-?\d+)/.exec(command)?.[1] ?? 0);
          controller.enqueue(envelope({ event: { end: { exited: true, status: `exit status ${code}`, ...(code ? { exitCode: code } : {}) } } }));
          controller.enqueue(envelope({}, 2));
          controller.close();
        },
        cancel() {
          dropped.push(command);
        },
      });
      return new Response(stream, { headers: { "content-type": "application/connect+json" } });
    },
  });

  return {
    apiUrl: `http://127.0.0.1:${api.port}`,
    sandboxUrl: `http://127.0.0.1:${envd.port}`,
    seen,
    sandboxes,
    templates,
    failNext: (match: string, status: number, body: unknown = { message: "try again" }, times = 1) => failures.push({ match, status, body, times }),
    async stop() {
      await Promise.all([api.stop(true), envd.stop(true)]);
    },
  };
}
