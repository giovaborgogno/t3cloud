import { and, eq } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import { MAX_UPLOAD_BYTES, readCapped, withinBodyLimit } from "../body.ts";
import type { Services } from "../core/services.ts";
import { purpose } from "../vault/vault.ts";
import { MODEL_ORIGINS, MODEL_PROVIDERS, relayTarget, type ModelOrigins, type ModelProvider } from "./providers.ts";
import { relayedSandbox, sentModelToken } from "./token.ts";

const MAX_ERROR_BYTES = 64 * 1024;
const LONGEST_ANSWER_MS = 60 * 60_000;

const HOP_BY_HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];
const NOT_SENT = new Set([
  ...HOP_BY_HOP, "host", "expect", "cookie", "origin", "referer", "accept-encoding",
  "authorization", "x-api-key", "api-key", "openai-organization", "openai-project",
  "forwarded", "via", "x-real-ip", "x-client-ip", "true-client-ip",
]);
const NOT_SENT_PREFIXES = ["x-forwarded-", "cf-", "x-railway-", "sec-"];
const NOT_RETURNED = new Set([...HOP_BY_HOP, "set-cookie", "content-encoding", "content-length", "alt-svc", "strict-transport-security"]);

const named = (headers: Headers) => new Set((headers.get("connection") ?? "").split(",").map((name) => name.trim().toLowerCase()));

export function headersToProvider(sent: Headers, [name, value]: readonly [string, string]) {
  const perHop = named(sent);
  const headers = new Headers();
  sent.forEach((content, header) => {
    if (!NOT_SENT.has(header) && !perHop.has(header) && !NOT_SENT_PREFIXES.some((prefix) => header.startsWith(prefix))) headers.set(header, content);
  });
  headers.set("accept-encoding", "identity");
  headers.set(name, value);
  return headers;
}

export function headersToSandbox(received: Headers, key: string) {
  const perHop = named(received);
  const headers = new Headers();
  received.forEach((content, header) => {
    if (!NOT_RETURNED.has(header) && !perHop.has(header) && !content.includes(key)) headers.set(header, content);
  });
  headers.set("cache-control", "no-store");
  return headers;
}

const refuse = (status: number, type: string, message: string, headers = new Headers({ "cache-control": "no-store" })) => {
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify({ type: "error", error: { type, code: type, message } }), { status, headers });
};

export class ModelRelay {
  constructor(
    private readonly svc: Services,
    private readonly origins: ModelOrigins = MODEL_ORIGINS,
  ) {}

  private async keyOf(organizationId: string, provider: ModelProvider) {
    const name = MODEL_PROVIDERS[provider].key;
    const [row] = await this.svc.db.select({ value: schema.credential.value }).from(schema.credential).where(and(
      eq(schema.credential.organizationId, organizationId), eq(schema.credential.name, name),
    ));
    return row ? (await this.svc.keys.cipher(organizationId)).open(row.value, purpose.credential(name)).trim() : null;
  }

  async handle(request: Request): Promise<Response> {
    const token = sentModelToken(request.headers);
    const sandbox = token && (await relayedSandbox(this.svc, token));
    if (!sandbox) return refuse(401, "authentication_error", "The model token is invalid or its sandbox is no longer running.");
    const url = new URL(request.url);
    const target = relayTarget(url.pathname);
    if (!target || !MODEL_PROVIDERS[target.provider].allowed.some((route) => route.test(`${request.method} ${target.path}`)))
      return request.method === "GET" && request.headers.get("upgrade") && target?.path === "/v1/responses"
        ? refuse(426, "invalid_request_error", "The model relay only accepts HTTP requests. Turn off WebSockets and try again.")
        : refuse(404, "not_found_error", "The model relay does not support this method or path.");
    const { name, authorize } = MODEL_PROVIDERS[target.provider];
    const key = await this.keyOf(sandbox.organizationId, target.provider);
    if (!key) return refuse(401, "authentication_error", `No ${name} API key is available. Add one in t3cloud under Credentials.`);
    const bounded = await withinBodyLimit(request, MAX_UPLOAD_BYTES);
    if (!bounded) return refuse(413, "request_too_large", "Model requests can be up to 50 MiB.");
    return this.ask(bounded, request.signal, `${this.origins[target.provider]}${target.path}${url.search}`, name, key, authorize(key));
  }

  private async ask(request: Request, hungUp: AbortSignal, target: string, name: string, key: string, authorization: readonly [string, string]) {
    const unanswered = () => refuse(502, "api_error", `The model relay received no usable response from ${name}.`);
    try {
      const answer = await fetch(target, {
        method: request.method,
        headers: headersToProvider(request.headers, authorization),
        body: request.body,
        redirect: "manual",
        signal: AbortSignal.any([hungUp, AbortSignal.timeout(LONGEST_ANSWER_MS)]),
        timeout: false,
      } as RequestInit);
      if (answer.ok) return new Response(answer.body, { status: answer.status, headers: headersToSandbox(answer.headers, key) });
      if (answer.status < 400) {
        await answer.body?.cancel();
        return unanswered();
      }
      return await this.failed(answer, name, key);
    } catch {
      if (!hungUp.aborted) console.error(`[t3cloud] ${name} did not answer a relayed request`);
      return unanswered();
    }
  }

  private async failed(answer: Response, name: string, key: string) {
    const headers = headersToSandbox(answer.headers, key);
    if (answer.status === 401) {
      await answer.body?.cancel();
      return refuse(401, "authentication_error", `${name} rejected the API key saved in t3cloud. Check it under Credentials.`, headers);
    }
    const body = await readCapped(answer, MAX_ERROR_BYTES);
    if (!body) return refuse(answer.status, "api_error", `${name} returned an error.`, headers);
    return new Response(new TextDecoder().decode(body).replaceAll(key, "••••••"), { status: answer.status, headers });
  }
}
