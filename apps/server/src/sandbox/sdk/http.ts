import { codeForStatus, SandboxError, type SandboxErrorCode } from "./errors.ts";
import { isJsonObject, type JsonValue } from "./json.ts";

export interface HttpPlane {
  readonly baseUrl: (sandboxId: string | undefined) => string;
  readonly credentials: (sandboxId: string | undefined) => Record<string, string>;
  readonly retriesWrites: boolean;
}

export interface HttpOptions<Plane extends string> {
  readonly provider: string;
  readonly label: string;
  readonly planes: Record<Plane, HttpPlane>;
  readonly timeoutMs?: number;
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface HttpRequest<Plane extends string> {
  readonly plane: Plane;
  readonly method: Method;
  readonly path: string;
  readonly params?: Record<string, string>;
  readonly query?: Record<string, string | number | undefined>;
  readonly body?: JsonValue | FormData | Uint8Array<ArrayBuffer>;
  readonly headers?: Record<string, string>;
  readonly sandboxId?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

const RETRIES = 3;
const RETRIED_STATUSES = new Set([429, 502, 503, 504]);
const SAFE_METHODS = new Set<Method>(["GET", "PUT", "DELETE"]);
const NEVER_SENT = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ConnectionRefused",
  "FailedToOpenSocket",
]);
const ERROR_BODY_BYTES = 64 * 1024;
const MESSAGE_CHARS = 500;

const isPrivateHost = (hostname: string) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

function neverSent(error: unknown, depth = 0): boolean {
  if (typeof error !== "object" || error === null || depth > 3) return false;
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  return (typeof code === "string" && NEVER_SENT.has(code)) || neverSent(cause, depth + 1);
}

async function errorMessage(response: Response) {
  const body = await response.text().then((all) => all.slice(0, ERROR_BODY_BYTES), () => "");
  try {
    const json = JSON.parse(body) as JsonValue;
    if (!isJsonObject(json)) return "";
    const nested = isJsonObject(json.error) ? json.error.message : json.error;
    const message = json.message ?? nested ?? json.detail;
    return typeof message === "string" ? message : "";
  } catch {
    return "";
  }
}

export function createHttp<Plane extends string>(options: HttpOptions<Plane>) {
  const { provider, label } = options;
  const timeoutMs = options.timeoutMs ?? 60_000;

  function urlFor(request: HttpRequest<Plane>) {
    const params = request.params ?? {};
    const path = request.path.replace(/\{(\w+)\}/g, (_, name: string) => {
      const value = params[name];
      if (!value || value === "." || value === "..")
        throw new SandboxError(`${label} was given an invalid ${name}.`, { code: "invalid_argument", provider, sandboxId: request.sandboxId });
      return encodeURIComponent(value);
    });
    const url = new URL(options.planes[request.plane].baseUrl(request.sandboxId).replace(/\/+$/, "") + path);
    if (url.protocol !== "https:" && !isPrivateHost(url.hostname))
      throw new SandboxError(`${label}'s address must use https.`, { code: "invalid_argument", provider });
    for (const [name, value] of Object.entries(request.query ?? {}))
      if (value !== undefined) url.searchParams.set(name, String(value));
    return url;
  }

  const send = async (request: HttpRequest<Plane>, signal: AbortSignal) => {
    const plane = options.planes[request.plane];
    const url = urlFor(request);
    const credentials = plane.credentials(request.sandboxId);
    const redact = (message: string) =>
      Object.values(credentials).reduce((kept, secret) => (secret ? kept.replaceAll(secret, "[redacted]") : kept), message);
    const fail = (code: SandboxErrorCode, what: string, status?: number) =>
      new SandboxError(`${label} ${request.method} ${request.path} ${redact(what)}`, { code, provider, sandboxId: request.sandboxId, status });
    const isWrite = !SAFE_METHODS.has(request.method);
    const retries = isWrite && !plane.retriesWrites ? 0 : RETRIES;
    const deadline = performance.now() + (request.timeoutMs ?? timeoutMs);
    const raw = request.body instanceof FormData || request.body instanceof Uint8Array;
    const headers = new Headers({ "user-agent": "t3cloud", ...credentials, ...request.headers });
    if (request.body !== undefined && !raw) headers.set("content-type", "application/json");

    for (let attempt = 0; ; attempt++) {
      const backoff = Math.min(500 * 2 ** attempt, 8_000) * (0.5 + Math.random() / 2);
      let response: Response;
      try {
        response = await fetch(url, {
          method: request.method,
          headers,
          body: request.body === undefined ? undefined : raw ? (request.body as FormData | Uint8Array<ArrayBuffer>) : JSON.stringify(request.body),
          signal,
          redirect: "manual",
        });
      } catch (error) {
        if (request.signal?.aborted) throw fail("aborted", "was cancelled.");
        if (signal.aborted) throw fail(isWrite ? "outcome_unknown" : "timeout", "got no answer in time.");
        if (!neverSent(error)) throw fail(isWrite ? "outcome_unknown" : "unavailable", "lost its connection.");
        if (attempt >= retries || performance.now() + backoff >= deadline) throw fail("unavailable", "could not connect.");
        await Bun.sleep(backoff);
        continue;
      }
      if (response.ok) return response;
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        throw fail("provider", `answered with a redirect (${response.status}), which t3cloud doesn't follow.`, response.status);
      }
      const after = response.headers.get("retry-after")?.trim() ?? "";
      const wait = /^\d+$/.test(after) ? Number(after) * 1000 : backoff;
      if (RETRIED_STATUSES.has(response.status) && attempt < retries && performance.now() + wait < deadline) {
        await response.body?.cancel().catch(() => undefined);
        await Bun.sleep(wait);
        continue;
      }
      const message = (await errorMessage(response)).slice(0, MESSAGE_CHARS);
      throw fail(codeForStatus(response.status), `failed with ${response.status}${message ? `: ${message}` : "."}`, response.status);
    }
  };

  return {
    async request(request: HttpRequest<Plane>) {
      const timeout = AbortSignal.timeout(request.timeoutMs ?? timeoutMs);
      const response = await send(request, request.signal ? AbortSignal.any([request.signal, timeout]) : timeout);
      const body = await response.text().catch(() => {
        throw new SandboxError(`${label} ${request.method} ${request.path} answered, but its answer was lost.`, {
          code: SAFE_METHODS.has(request.method) ? "unavailable" : "outcome_unknown", provider, sandboxId: request.sandboxId,
        });
      });
      let json: JsonValue | undefined;
      try {
        json = body.trim() ? (JSON.parse(body) as JsonValue) : undefined;
      } catch {
        throw new SandboxError(`${label} ${request.method} ${request.path} did not answer with JSON.`, {
          code: "provider", provider, sandboxId: request.sandboxId,
        });
      }
      return { json, headers: response.headers };
    },
    stream: (request: HttpRequest<Plane> & { readonly signal: AbortSignal }) => send(request, request.signal),
  };
}

export type Http<Plane extends string> = ReturnType<typeof createHttp<Plane>>;
