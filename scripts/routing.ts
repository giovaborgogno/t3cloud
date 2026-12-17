import { WsRpcGroup } from "../vendor/t3code/packages/contracts/src/rpc.ts";

type Key = "thread" | "project" | "path" | "global";

const TABLE = new URL("../routing/methods.json", import.meta.url).pathname;

function payloadFields(schema: any): string[] {
  const out = new Set<string>();
  const walk = (ast: any, depth: number) => {
    if (!ast || depth > 4) return;
    for (const p of ast.propertySignatures ?? []) out.add(String(p.name));
    for (const t of ast.types ?? []) walk(t, depth + 1);
    for (const link of ast.encoding ?? []) walk(link.to, depth + 1);
  };
  walk(schema?.ast, 0);
  return [...out];
}

function classify(fields: string[]): Key {
  if (fields.includes("threadId")) return "thread";
  if (fields.includes("projectId")) return "project";
  if (fields.some((f) => f === "cwd" || f === "workspaceRoot" || f === "path")) return "path";
  return "global";
}

const current: Record<string, Key> = {};
for (const [tag, rpc] of (WsRpcGroup as any).requests as Map<string, any>) {
  current[tag] = classify(payloadFields(rpc.payloadSchema));
}
const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));

if (process.argv.includes("--check")) {
  const committed = (await Bun.file(TABLE).json()) as Record<string, Key>;
  const added = Object.keys(sorted).filter((t) => !(t in committed));
  const removed = Object.keys(committed).filter((t) => !(t in sorted));
  const changed = Object.keys(sorted).filter((t) => t in committed && committed[t] !== sorted[t]);
  console.log(
    `methods: ${Object.keys(sorted).length}  added: ${added.length}  removed: ${removed.length}  rekeyed: ${changed.length}`,
  );
  for (const t of added) console.log(`  + ${t} (${sorted[t]})`);
  for (const t of removed) console.log(`  - ${t}`);
  for (const t of changed) console.log(`  ~ ${t}: ${committed[t]} -> ${sorted[t]}`);
  process.exit(added.length + removed.length + changed.length === 0 ? 0 : 1);
}

await Bun.write(TABLE, JSON.stringify(sorted, null, 2) + "\n");
const counts: Record<string, number> = {};
for (const k of Object.values(sorted)) counts[k] = (counts[k] ?? 0) + 1;
console.log(`wrote ${Object.keys(sorted).length} methods`, counts);
