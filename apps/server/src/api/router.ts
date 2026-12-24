import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";
import { T3CloudError, jsonCodec, operations, type AnyOperation, type InputOf, type Permission } from "@t3cloud/contract";
import { resolveActor } from "../auth/actor.ts";
import type { Auth } from "../auth/auth.ts";
import { withinBodyLimit } from "../body.ts";
import type { Actor, Services } from "../core/services.ts";
import type { Handlers } from "./handlers.ts";

const ROLE_PERMISSIONS: Record<string, readonly Permission[]> = {
  owner: ["organization:read", "organization:write", "organization:admin"],
  admin: ["organization:read", "organization:write", "organization:admin"],
  member: ["organization:read", "organization:write"],
};

type Handler = (actor: Actor, input: unknown) => Promise<unknown>;
type Params = Readonly<Record<string, string | undefined>>;

function errorResponse(error: unknown) {
  if (error instanceof T3CloudError) return HttpServerResponse.jsonUnsafe(error.toBody(), { status: error.status });
  console.error("[t3cloud] request failed", error);
  return HttpServerResponse.jsonUnsafe(new T3CloudError("internal", "Something went wrong on the server.").toBody(), { status: 500 });
}

export function requirePermission(op: AnyOperation, actor: Actor) {
  const allowed = ROLE_PERMISSIONS[actor.role] ?? [];
  if (!allowed.includes(op.permission)) throw new T3CloudError("forbidden", `This needs the ${op.permission} permission.`);
}

export async function runOperation(handlers: Handlers, op: AnyOperation, actor: Actor, input: unknown) {
  requirePermission(op, actor);
  return Schema.encodeUnknownSync(jsonCodec(op.output))(await (handlers[op.id] as Handler)(actor, input));
}

export function apiRoutes(svc: Services, auth: Auth, handlers: Handlers) {
  async function execute(op: AnyOperation, request: Request, params: Params) {
    if (request.method !== "GET") refuseCrossSite(request, svc.config.publicUrl);
    const actor = await resolveActor(auth, svc.db, request);
    const encoded = await runOperation(handlers, op, actor, await decodeInput(op, request, params));
    return HttpServerResponse.jsonUnsafe(encoded, { headers: { "cache-control": "no-store" } });
  }

  const paths = Map.groupBy(operations, (op) => op.path);
  const routes = Array.from(paths, ([path, group]) =>
    HttpRouter.route("*", `/t3cloud/v1${path.replace(/\{(\w+)\}/g, ":$1")}`, (request) =>
      Effect.gen(function* () {
        const op = group.find((candidate) => candidate.method === request.method);
        if (!op) return errorResponse(new T3CloudError("invalid_input", "Method not allowed."));
        const params = yield* HttpRouter.params;
        return yield* Effect.promise(async () => {
          const bounded = await withinBodyLimit(request.source as Request);
          return bounded ? execute(op, bounded, params).catch(errorResponse) : HttpServerResponse.empty({ status: 413 });
        });
      }),
    ),
  );
  return [...routes, HttpRouter.route("*", "/t3cloud/v1/*", errorResponse(new T3CloudError("not_found", "No such operation.")))];
}

function parseValue(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

const decoderOf = (op: Pick<AnyOperation, "input">) => Schema.decodeUnknownExit(jsonCodec(op.input), { onExcessProperty: "error" });

function decodedOr400<Value>(decoded: Exit.Exit<Value, unknown>) {
  if (decoded._tag === "Success") return decoded.value;
  throw new T3CloudError("invalid_input", String(decoded.cause).replace(/^SchemaError\(/, "").replace(/\)$/, "").slice(0, 1000));
}

export const decodeJsonInput = <Op extends Pick<AnyOperation, "input">>(op: Op, input: unknown) => decodedOr400(decoderOf(op)(input));

async function decodeInput<Op extends AnyOperation>(op: Op, request: Request, params: Params): Promise<InputOf<Op>> {
  const decode = decoderOf(op);
  let decoded;
  if (request.method === "GET" || request.method === "DELETE") {
    const query = [...new URL(request.url).searchParams];
    decoded = decode({ ...Object.fromEntries(query), ...params });
    if (decoded._tag === "Failure") {
      const parsed = Object.fromEntries(query.map(([key, value]) => [key, parseValue(value)]));
      const second = decode({ ...parsed, ...params });
      if (second._tag === "Success") decoded = second;
    }
  } else {
    const text = await request.text();
    if (text.length > 1_000_000) throw new T3CloudError("invalid_input", "The request body is too large.");
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new T3CloudError("invalid_input", "The body is not valid JSON.");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body))
      throw new T3CloudError("invalid_input", "The body must be a JSON object.");
    decoded = decode({ ...body, ...params });
  }
  return decodedOr400(decoded) as InputOf<Op>;
}

export function refuseCrossSite(request: Request, publicUrl: string) {
  const usesCookie = !request.headers.has("x-api-key") && !request.headers.has("authorization") && request.headers.has("cookie");
  if (!usesCookie) return;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  const sameOrigin = origin !== null ? origin === new URL(publicUrl).origin : site === "same-origin";
  if (!sameOrigin) throw new T3CloudError("forbidden", "t3cloud refuses requests from other sites.");
  if (request.method !== "DELETE" && !(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    throw new T3CloudError("invalid_input", "Send JSON with content-type application/json.");
}
