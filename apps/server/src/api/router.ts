import * as Schema from "effect/Schema";
import {
  BerthError,
  jsonCodec,
  operations,
  pathParams,
  type AnyOperation,
  type Permission,
} from "@berth/contract";
import { resolveActor } from "../auth/actor.ts";
import { deleteKey, listKeys } from "./apiKeys.ts";
import type { Auth } from "../auth/auth.ts";
import type { Actor, Services } from "../core/services.ts";
import type { UseCases } from "../core/usecases.ts";

type Handler = (actor: Actor, input: any) => Promise<unknown>;

const ROLE_PERMISSIONS: Record<string, readonly Permission[]> = {
  owner: ["organization:read", "organization:write", "organization:admin"],
  admin: ["organization:read", "organization:write", "organization:admin"],
  member: ["organization:read", "organization:write"],
};

function compile(path: string) {
  const names = pathParams(path);
  const regex = new RegExp(`^${path.replace(/\{\w+\}/g, "([^/]+)")}$`);
  return { names, regex };
}

export function makeApi(svc: Services, auth: Auth, usecases: UseCases) {
  const handlers: Record<AnyOperation["id"], Handler> = {
    "account.get": (actor) => usecases.account(actor),
    "account.setSandboxKey": (actor, input) => usecases.setSandboxKey(actor, input),
    "account.setSandboxPlan": (actor, input) => usecases.setSandboxPlan(actor, input),
    "apiKeys.list": (actor) => listKeys(svc, actor),
    "apiKeys.create": async (actor, input) => {
      const created = await auth.api.createApiKey({ body: { name: input.name, userId: actor.userId } });
      return { id: created.id, key: created.key };
    },
    "apiKeys.delete": (actor, input) => deleteKey(svc, actor, input.id),
    "credentials.list": (actor) => usecases.credentialsList(actor),
    "credentials.set": (actor, input) => usecases.credentialsSet(actor, input),
    "credentials.delete": (actor, input) => usecases.credentialsDelete(actor, input),
    "environments.list": (actor) => usecases.environmentsList(actor),
    "environments.get": (actor, input) => usecases.environmentsGet(actor, input),
    "environments.create": (actor, input) => usecases.environmentsCreate(actor, input),
    "environments.update": (actor, input) => usecases.environmentsUpdate(actor, input),
    "environments.delete": (actor, input) => usecases.environmentsDelete(actor, input),
    "builds.list": (actor, input) => usecases.buildsList(actor, input),
    "builds.get": (actor, input) => usecases.buildsGet(actor, input),
    "builds.logs": (actor, input) => usecases.buildsLogs(actor, input),
    "builds.start": (actor, input) => usecases.buildsStart(actor, input),
    "connections.create": (actor) => usecases.connectionsCreate(actor),
    "connections.list": (actor) => usecases.connectionsList(actor),
    "connections.revoke": (actor, input) => usecases.connectionsRevoke(actor, input),
    "threads.list": (actor, input) => usecases.threadsList(actor, input),
    "threads.get": (actor, input) => usecases.threadsGet(actor, input),
    "threads.sleep": (actor, input) => usecases.threadsSleep(actor, input),
    "threads.wake": (actor, input) => usecases.threadsWake(actor, input),
    "threads.delete": (actor, input) => usecases.threadsDelete(actor, input),
    "repositories.available": (actor, input) => usecases.repositoriesAvailable(actor, input),
  };

  const routes = operations.map((op) => ({ op, ...compile(op.path), handler: handlers[op.id] }));

  const errorResponse = (error: unknown) => {
    const failure =
      error instanceof BerthError
        ? error
        : (() => {
            console.error("[berth] request failed", error);
            return new BerthError("internal", "Something went wrong on the server.");
          })();
    return Response.json(failure.toBody(), { status: failure.status });
  };

  return async function handle(request: Request, path: string): Promise<Response> {
    try {
      const route = routes.find((candidate) => candidate.op.method === request.method && candidate.regex.test(path));
      if (!route) {
        const known = routes.some((candidate) => candidate.regex.test(path));
        throw new BerthError(known ? "invalid_input" : "not_found", known ? "Method not allowed." : "No such operation.");
      }
      if (request.method !== "GET") refuseCrossSite(request, svc.config.publicUrl);
      const actor = await resolveActor(auth, svc.db, request);
      const allowed = ROLE_PERMISSIONS[actor.role] ?? [];
      if (!allowed.includes(route.op.permission))
        throw new BerthError("forbidden", `This needs the ${route.op.permission} permission.`);
      const match = route.regex.exec(path)!;
      const raw: Record<string, unknown> = {};
      route.names.forEach((name, index) => (raw[name] = decodeURIComponent(match[index + 1]!)));
      const codec = jsonCodec(route.op.input);
      const decode = (value: Record<string, unknown>) =>
        Schema.decodeUnknownExit(codec)(value, { onExcessProperty: "error" });
      let decoded;
      if (request.method === "GET" || request.method === "DELETE") {
        const query = [...new URL(request.url).searchParams].filter(([key]) => !route.names.includes(key));
        const asText = { ...raw, ...Object.fromEntries(query) };
        decoded = decode(asText);
        if (decoded._tag === "Failure") {
          const parsed = Object.fromEntries(
            query.map(([key, value]) => {
              try {
                return [key, JSON.parse(value)];
              } catch {
                return [key, value];
              }
            }),
          );
          const second = decode({ ...raw, ...parsed });
          if (second._tag === "Success") decoded = second;
        }
      } else {
        const text = await request.text();
        if (text.length > 1_000_000) throw new BerthError("invalid_input", "The request body is too large.");
        const body = text ? (JSON.parse(text) as unknown) : {};
        if (typeof body !== "object" || body === null || Array.isArray(body))
          throw new BerthError("invalid_input", "The body must be a JSON object.");
        for (const [key, value] of Object.entries(body)) if (!route.names.includes(key)) raw[key] = value;
        decoded = decode(raw);
      }
      if (decoded._tag === "Failure")
        throw new BerthError("invalid_input", String(decoded.cause).replace(/^SchemaError\(/, "").replace(/\)$/, "").slice(0, 1000));
      const output = await route.handler(actor, decoded.value);
      const encoded = Schema.encodeUnknownSync(jsonCodec(route.op.output))(output);
      return Response.json(encoded, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      if (error instanceof SyntaxError) return errorResponse(new BerthError("invalid_input", "The body is not valid JSON."));
      return errorResponse(error);
    }
  };
}

export function refuseCrossSite(request: Request, publicUrl: string) {
  const usesCookie = !request.headers.has("x-api-key") && !request.headers.has("authorization") && request.headers.has("cookie");
  if (!usesCookie) return;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  const sameOrigin = origin !== null ? origin === new URL(publicUrl).origin : site === "same-origin";
  if (!sameOrigin) throw new BerthError("forbidden", "berth refuses requests from other sites.");
  if (request.method !== "DELETE" && !(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    throw new BerthError("invalid_input", "Send JSON with content-type application/json.");
}
