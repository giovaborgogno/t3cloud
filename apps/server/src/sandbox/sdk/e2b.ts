import { stripVTControlCharacters } from "node:util";
import type { AdapterOptions, SandboxAdapter, SandboxImage, SandboxPreview, SandboxResources } from "./adapter.ts";
import { connectEnvelope, connectFrames, ConnectStreamBroken, type ConnectFrame } from "./connect.ts";
import { isNotFound, SandboxError, type SandboxErrorCode } from "./errors.ts";
import { createHttp } from "./http.ts";
import { isJsonObject, stringRecord, text, type JsonObject, type JsonValue } from "./json.ts";

interface Connection {
  readonly domain: string;
  readonly envdAccessToken: string | undefined;
  readonly trafficAccessToken: string | undefined;
}

interface CommandStart {
  readonly command: string;
  readonly user?: "root" | "user";
  readonly timeoutMs?: number;
}

const PROVIDER = "e2b";
const ENVD_PORT = 49983;
const SHARED_ROUTING = new Set(["e2b.app", "e2b.dev", "e2b.pro"]);
const TRAFFIC_HEADER = "e2b-traffic-access-token";
const KEEPALIVE_SECONDS = "50";
const START_TIMEOUT_MS = 60_000;
const TIMEOUT_GRACE_MS = 5_000;
const BUILD_TIMEOUT_MS = 60 * 60_000;
const BUILD_POLL_MS = 1_000;
const MAX_LIST_PAGES = 1_000;
const IMPOSSIBLE_MEMORY_MB = 1024 * 1024;
const IMPOSSIBLE_DISK_MB = 100 * 1024 * 1024;

const RPC_CODES: Record<string, SandboxErrorCode> = {
  invalid_argument: "invalid_argument",
  unauthenticated: "auth",
  permission_denied: "auth",
  not_found: "not_found",
  resource_exhausted: "quota",
  unavailable: "unavailable",
  canceled: "timeout",
  deadline_exceeded: "timeout",
};

const seconds = (ms: number) => Math.ceil(ms / 1000);

function logLine(entry: JsonObject) {
  const time = new Date(text(entry.timestamp) ?? "");
  const at = Number.isNaN(time.getTime()) ? "" : `[${time.toISOString()}] `;
  return `${at}[${text(entry.level) ?? "info"}] ${stripVTControlCharacters(text(entry.message) ?? "")}`;
}

export function limitFrom(message: string, pattern: RegExp) {
  const match = pattern.exec(message);
  return match ? Number(match[1]) : null;
}

function eventOf(frame: ConnectFrame): JsonObject {
  const event = frame.kind === "message" && isJsonObject(frame.message) ? frame.message.event : undefined;
  return isJsonObject(event) ? event : {};
}

export function e2b(options: AdapterOptions): SandboxAdapter {
  const domain = process.env.E2B_DOMAIN || "e2b.app";
  const sandboxUrl = process.env.E2B_SANDBOX_URL;
  const connections = new Map<string, Connection>();

  const broken = (message: string, code: SandboxErrorCode = "provider", sandboxId?: string) =>
    new SandboxError(message, { code, provider: PROVIDER, sandboxId });

  const known = (id: string | undefined) => {
    const connection = id === undefined ? undefined : connections.get(id);
    if (!connection) throw broken("The E2B sandbox is not connected.", "not_found", id);
    return connection;
  };

  const http = createHttp({
    provider: PROVIDER,
    label: "E2B",
    planes: {
      api: {
        baseUrl: () => process.env.E2B_API_URL || `https://api.${domain}`,
        credentials: () => ({ "x-api-key": options.credentials.apiKey ?? "" }),
        retriesWrites: true,
      },
      envd: {
        baseUrl: (id) => {
          const host = known(id).domain;
          return sandboxUrl || (SHARED_ROUTING.has(host) ? `https://sandbox.${host}` : `https://${ENVD_PORT}-${id}.${host}`);
        },
        credentials: (id): Record<string, string> => {
          const token = known(id).envdAccessToken;
          return token ? { "x-access-token": token } : {};
        },
        retriesWrites: false,
      },
    },
  });

  const routing = (id: string) => ({ "e2b-sandbox-id": id, "e2b-sandbox-port": String(ENVD_PORT) });

  function remember(answer: JsonValue | undefined) {
    const id = isJsonObject(answer) ? text(answer.sandboxID) : undefined;
    if (!isJsonObject(answer) || !id) throw broken("E2B answered with a sandbox that has no ID.");
    connections.set(id, {
      domain: text(answer.domain) ?? domain,
      envdAccessToken: text(answer.envdAccessToken),
      trafficAccessToken: text(answer.trafficAccessToken),
    });
    return id;
  }

  async function connect(id: string) {
    const { json } = await http.request({
      plane: "api", method: "POST", path: "/v2/sandboxes/{id}/connect", params: { id }, sandboxId: id,
      body: { timeout: seconds(options.pauseAfterMs) },
    });
    remember(json);
  }

  async function opened(id: string, input: CommandStart, signal: AbortSignal) {
    const response = await http.stream({
      plane: "envd", method: "POST", path: "/process.Process/Start", sandboxId: id, signal,
      body: connectEnvelope({ process: { cmd: "/bin/bash", args: ["-l", "-c", input.command] }, stdin: false }),
      headers: {
        ...routing(id),
        "content-type": "application/connect+json",
        "connect-protocol-version": "1",
        "keepalive-ping-interval": KEEPALIVE_SECONDS,
        ...(input.user ? { authorization: `Basic ${btoa(`${input.user}:`)}` } : {}),
        ...(input.timeoutMs ? { "connect-timeout-ms": String(input.timeoutMs) } : {}),
      },
    });
    if (!response.body) throw broken("E2B did not open the command's stream.", "outcome_unknown", id);
    const frames = connectFrames(response.body);
    const first = await frames.next();
    if (first.done || !isJsonObject(eventOf(first.value).start)) {
      await frames.return();
      const refusal = !first.done && first.value.kind === "end" ? first.value.error : null;
      throw broken(`E2B did not start the command${refusal ? ` (${refusal})` : ""}.`, (refusal && RPC_CODES[refusal]) || "provider", id);
    }
    return frames;
  }

  async function withStartDeadline<T>(id: string, controller: AbortController, start: () => Promise<T>) {
    const timer = setTimeout(() => controller.abort(), START_TIMEOUT_MS);
    try {
      return await start();
    } catch (error) {
      if (error instanceof SandboxError) throw error;
      throw broken("E2B did not say whether the command started.", "outcome_unknown", id);
    } finally {
      clearTimeout(timer);
    }
  }

  async function refusalOf(size: { cpuCount: number; memoryMB: number; minFreeDiskMb?: number }) {
    try {
      await http.request({ plane: "api", method: "POST", path: "/v3/templates", body: { name: "t3cloud-limits-probe", ...size } });
    } catch (error) {
      return String(error instanceof Error ? error.message : error);
    }
    throw new Error("E2B accepted a template larger than any plan allows.");
  }

  return {
    async limits(): Promise<SandboxResources> {
      const [cpu, memory, disk] = await Promise.all([
        refusalOf({ cpuCount: 32, memoryMB: IMPOSSIBLE_MEMORY_MB }),
        refusalOf({ cpuCount: 1, memoryMB: IMPOSSIBLE_MEMORY_MB }),
        refusalOf({ cpuCount: 1, memoryMB: 512, minFreeDiskMb: IMPOSSIBLE_DISK_MB }),
      ]);
      const cpus = limitFrom(cpu, /CPU count can't be higher than (\d+)/) ?? (/Memory can't be higher/.test(cpu) ? 32 : null);
      const memoryMb = limitFrom(memory, /Memory can't be higher than (\d+) MiB/);
      const diskMb = limitFrom(disk, /free disk can't be higher than (\d+) MiB/);
      if (cpus === null || memoryMb === null || diskMb === null)
        throw new Error(`E2B did not say its limits in a way t3cloud reads: ${[cpu, memory, disk].join(" | ").slice(0, 500)}`);
      return { cpus, memoryGb: Math.floor(memoryMb / 1024), diskGb: Math.floor(diskMb / 1024) };
    },
    async hasImage(name) {
      try {
        await http.request({ plane: "api", method: "GET", path: "/templates/aliases/{alias}", params: { alias: name } });
        return true;
      } catch (error) {
        if (error instanceof SandboxError && error.status === 403) return true;
        if (isNotFound(error)) return false;
        throw error;
      }
    },
    async buildImage(image: SandboxImage, onLog) {
      const deadline = Date.now() + BUILD_TIMEOUT_MS;
      const { json: requested } = await http.request({
        plane: "api", method: "POST", path: "/v3/templates",
        body: {
          name: image.name,
          cpuCount: image.resources.cpus,
          memoryMB: image.resources.memoryGb * 1024,
          minFreeDiskMb: image.resources.diskGb * 1024,
        },
      });
      const template = isJsonObject(requested) ? text(requested.templateID) : undefined;
      const build = isJsonObject(requested) ? text(requested.buildID) : undefined;
      if (!template || !build) throw broken("E2B answered with a template build that has no ID.");
      const params = { template, build };
      await http.request({
        plane: "api", method: "POST", path: "/v2/templates/{template}/builds/{build}", params,
        body: {
          fromImage: image.from,
          force: false,
          steps: image.steps.map((step) => ({ type: "RUN", args: step.root ? [step.command, "root"] : [step.command], force: false })),
        },
      });
      for (let logsOffset = 0; ; ) {
        const { json: status } = await http.request({
          plane: "api", method: "GET", path: "/templates/{template}/builds/{build}/status", params, query: { logsOffset },
        });
        if (!isJsonObject(status)) throw broken("E2B answered with a template build that has no status.");
        const entries = Array.isArray(status.logEntries) ? status.logEntries.filter(isJsonObject) : [];
        logsOffset += entries.length;
        for (const entry of entries) onLog(logLine(entry));
        const settled = status.status === "ready" || status.status === "error";
        if (settled && !entries.length) {
          if (status.status === "ready") return;
          const reason = isJsonObject(status.reason) ? text(status.reason.message) : undefined;
          throw broken(`E2B could not build the template${reason ? `: ${reason.slice(0, 500)}` : "."}`);
        }
        if (Date.now() > deadline) throw broken("E2B took too long to build the template.", "timeout");
        if (!settled) await Bun.sleep(BUILD_POLL_MS);
      }
    },
    async create(input) {
      const { json } = await http.request({
        plane: "api", method: "POST", path: "/v2/sandboxes",
        body: {
          templateID: input.source.kind === "template" ? input.source.name : input.source.id,
          metadata: input.labels,
          timeout: seconds(options.pauseAfterMs),
          autoPause: true,
          autoResume: { enabled: false },
          network: {
            ...(input.allowOut ? { allowOut: [...input.allowOut], denyOut: ["0.0.0.0/0"] } : {}),
            allowPublicTraffic: false,
            exposeLocalhostPorts: false,
          },
        },
      });
      return remember(json);
    },
    async run(id, input) {
      await connect(id);
      const controller = new AbortController();
      const tooLong = () => broken(`The command took longer than ${seconds(input.timeoutMs)} s.`, "timeout", id);
      const frames = await withStartDeadline(id, controller, () =>
        opened(id, { command: input.command, user: input.root ? "root" : "user", timeoutMs: input.timeoutMs }, controller.signal));
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        controller.abort();
      }, input.timeoutMs + TIMEOUT_GRACE_MS);
      const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
      let exitCode: number | null = null;
      try {
        for await (const frame of frames) {
          if (frame.kind === "end") {
            if (frame.error === "deadline_exceeded") throw tooLong();
            if (frame.error) throw broken(`E2B stopped following the command (${frame.error}).`, RPC_CODES[frame.error] ?? "provider", id);
            continue;
          }
          const { data, end } = eventOf(frame);
          if (isJsonObject(end)) {
            exitCode = typeof end.exitCode === "number" ? end.exitCode : 0;
            continue;
          }
          if (!isJsonObject(data)) continue;
          for (const stream of ["stdout", "stderr"] as const) {
            const encoded = text(data[stream]);
            const chunk = encoded && decoders[stream].decode(Buffer.from(encoded, "base64"), { stream: true });
            if (chunk) input.onOutput(stream, chunk);
          }
        }
      } catch (error) {
        if (late) throw tooLong();
        if (error instanceof SandboxError) throw error;
        const reason = error instanceof ConnectStreamBroken ? error.message : "the connection dropped";
        throw broken(`E2B lost track of the command: ${reason}. It may still be running.`, "outcome_unknown", id);
      } finally {
        clearTimeout(timer);
      }
      for (const stream of ["stdout", "stderr"] as const) {
        const rest = decoders[stream].decode();
        if (rest) input.onOutput(stream, rest);
      }
      if (exitCode === null) throw broken("E2B ended the command without its result.", "outcome_unknown", id);
      return exitCode;
    },
    async start(id, command) {
      await connect(id);
      const controller = new AbortController();
      const frames = await withStartDeadline(id, controller, () => opened(id, { command }, controller.signal));
      await frames.return();
    },
    async writeFile(id, path, content) {
      await connect(id);
      const form = new FormData();
      form.append("file", new Blob([content]), path);
      await http.request({
        plane: "envd", method: "POST", path: "/files", sandboxId: id, query: { path }, body: form, headers: routing(id),
      });
    },
    async snapshot(id) {
      const { json } = await http.request({
        plane: "api", method: "POST", path: "/sandboxes/{id}/snapshots", params: { id }, sandboxId: id, body: { memory: false },
      });
      const snapshot = isJsonObject(json) ? text(json.snapshotID) : undefined;
      if (!snapshot) throw broken("E2B answered with a snapshot that has no ID.", "provider", id);
      return snapshot;
    },
    async deleteSnapshot(snapshot) {
      try {
        await http.request({ plane: "api", method: "DELETE", path: "/templates/{snapshot}", params: { snapshot } });
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    },
    async pause(id) {
      try {
        await http.request({ plane: "api", method: "POST", path: "/sandboxes/{id}/pause", params: { id }, sandboxId: id, body: {} });
      } catch (error) {
        if (!(error instanceof SandboxError && error.status === 409)) throw error;
      }
    },
    resume: connect,
    async keepRunning(id) {
      await http.request({
        plane: "api", method: "POST", path: "/sandboxes/{id}/timeout", params: { id }, sandboxId: id,
        body: { timeout: seconds(options.pauseAfterMs) },
      });
    },
    async destroy(id) {
      try {
        await http.request({ plane: "api", method: "DELETE", path: "/sandboxes/{id}", params: { id }, sandboxId: id });
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      connections.delete(id);
    },
    async state(id) {
      try {
        const { json } = await http.request({ plane: "api", method: "GET", path: "/sandboxes/{id}", params: { id }, sandboxId: id });
        return isJsonObject(json) && json.state === "running" ? "running" : "paused";
      } catch (error) {
        if (isNotFound(error)) return "gone";
        throw error;
      }
    },
    async preview(id, port): Promise<SandboxPreview> {
      if (!connections.get(id)?.trafficAccessToken) await connect(id);
      const token = known(id).trafficAccessToken;
      return { url: `https://${port}-${id}.${domain}`, headers: token ? { [TRAFFIC_HEADER]: token } : {} };
    },
    async list() {
      const found: Awaited<ReturnType<SandboxAdapter["list"]>> = [];
      let nextToken: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const { json, headers } = await http.request({
          plane: "api", method: "GET", path: "/v2/sandboxes", query: { state: "running,paused", nextToken },
        });
        if (!Array.isArray(json)) throw broken("E2B answered with something other than a list of sandboxes.");
        for (const item of json) {
          const ref = isJsonObject(item) ? text(item.sandboxID) : undefined;
          if (isJsonObject(item) && ref)
            found.push({ ref, metadata: stringRecord(item.metadata), state: item.state === "running" ? "running" : "paused" });
        }
        nextToken = headers.get("x-next-token") || undefined;
        if (!nextToken) return found;
      }
      throw broken("E2B listed more sandboxes than t3cloud can read.");
    },
  };
}
