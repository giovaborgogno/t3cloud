import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as RpcSchema from "effect/rpc/RpcSchema";

type Key = "thread" | "project" | "path" | "global";
type Entry = { key: Key; stream: boolean; policy: string; [field: string]: unknown };

const METHODS = new URL("../apps/server/src/gateway/inventory.json", import.meta.url).pathname;
const ROUTES = new URL("../apps/server/src/gateway/http-routes.json", import.meta.url).pathname;
const HTTP_SOURCE = new URL("../t3/contracts/src/environmentHttp.ts", import.meta.url).pathname;

const ALLOWED_ROUTES: Record<string, "native" | "thread"> = {
  "GET /.well-known/t3/environment": "native",
  "GET /api/auth/session": "native",
  "POST /oauth/token": "native",
  "POST /api/auth/websocket-ticket": "native",
  "POST /api/auth/websocket-ticket/:use": "native",
  "GET /api/orchestration/shell": "native",
  "POST /api/pull-requests/diff": "native",
  "POST /oauth/mcp/register": "native",
  "POST /oauth/mcp/decision": "native",
  "POST /oauth/mcp/token": "native",
  "POST /oauth/mcp/revoke": "native",
  "GET /api/orchestration/threads/:threadId": "thread",
  "GET /api/orchestration/threads/:threadId/transcript": "thread",
  "GET /api/orchestration/threads/:threadId/bounded": "thread",
  "GET /api/orchestration/threads/:threadId/history": "thread",
};

function payloadFields(schema: unknown): string[] {
  const out = new Set<string>();
  const walk = (ast: any, depth: number) => {
    if (!ast || depth > 4) return;
    for (const property of ast.propertySignatures ?? []) out.add(String(property.name));
    for (const member of ast.types ?? []) walk(member, depth + 1);
    for (const link of ast.encoding ?? []) walk(link.to, depth + 1);
  };
  walk((schema as { ast?: unknown })?.ast, 0);
  return [...out];
}

function classify(fields: string[]): Key {
  if (fields.includes("threadId")) return "thread";
  if (fields.includes("projectId")) return "project";
  if (fields.some((field) => field === "cwd" || field === "workspaceRoot" || field === "path")) return "path";
  return "global";
}

export function currentMethods() {
  const out: Record<string, { key: Key; stream: boolean }> = {};
  for (const [tag, rpc] of (WsRpcGroup as unknown as { requests: Map<string, any> }).requests)
    out[tag] = { key: classify(payloadFields(rpc.payloadSchema)), stream: RpcSchema.isStreamSchema(rpc.successSchema) };
  return out;
}

export async function currentRoutes() {
  const source = await Bun.file(HTTP_SOURCE).text();
  const constants = new Map<string, string>();
  for (const match of source.matchAll(/const (\w+)\s*=\s*"(\/[^"]*)"/g)) constants.set(match[1]!, match[2]!);
  const routes = new Set<string>();
  for (const match of source.matchAll(/HttpApiEndpoint\.(get|post|put|patch|del|delete)\(\s*"[^"]+",\s*(?:"([^"]+)"|(\w+))/g)) {
    const method = match[1] === "del" ? "DELETE" : match[1]!.toUpperCase();
    const path = match[2] ?? constants.get(match[3]!) ?? `<${match[3]}>`;
    routes.add(`${method} ${path}`);
  }
  return [...routes].sort();
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const methods = (await Bun.file(METHODS).json()) as Record<string, Entry>;
  const routes = (await Bun.file(ROUTES).exists() ? await Bun.file(ROUTES).json() : {}) as Record<string, string>;
  const live = currentMethods();
  const problems: string[] = [];
  const nextMethods: Record<string, Entry> = {};
  for (const [tag, shape] of Object.entries(live).sort(([a], [b]) => a.localeCompare(b))) {
    const known = methods[tag];
    if (!known) {
      problems.push(`+ method ${tag} (${shape.key}) has no policy; added as deny`);
      nextMethods[tag] = { ...shape, policy: "deny" };
      continue;
    }
    if (known.key !== shape.key || known.stream !== shape.stream) {
      problems.push(`~ method ${tag} changed shape: ${known.key}/${known.stream} -> ${shape.key}/${shape.stream}; set to deny`);
      nextMethods[tag] = { ...shape, policy: "deny" };
      continue;
    }
    nextMethods[tag] = known;
  }
  for (const tag of Object.keys(methods)) if (!(tag in live)) problems.push(`- method ${tag} is gone from T3`);
  const nextRoutes: Record<string, string> = {};
  for (const route of await currentRoutes()) {
    nextRoutes[route] = ALLOWED_ROUTES[route] ?? "deny";
    if (!(route in routes)) problems.push(`+ route ${route} -> ${nextRoutes[route]}`);
    else if (routes[route] !== nextRoutes[route]) problems.push(`~ route ${route}: ${routes[route]} -> ${nextRoutes[route]}`);
  }
  for (const route of Object.keys(routes)) if (!(route in nextRoutes)) problems.push(`- route ${route} is gone from T3`);
  const counts: Record<string, number> = {};
  for (const entry of Object.values(nextMethods)) counts[entry.policy] = (counts[entry.policy] ?? 0) + 1;
  console.log(`methods: ${Object.keys(nextMethods).length} ${JSON.stringify(counts)}  routes: ${Object.keys(nextRoutes).length}`);
  for (const problem of problems) console.log(`  ${problem}`);
  if (check) process.exit(problems.length ? 1 : 0);
  await Bun.write(METHODS, `${JSON.stringify(nextMethods, null, 2)}\n`);
  await Bun.write(ROUTES, `${JSON.stringify(nextRoutes, null, 2)}\n`);
}
