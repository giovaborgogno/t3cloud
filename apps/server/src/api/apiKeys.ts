import { and, desc, eq } from "drizzle-orm";
import { T3CloudError } from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import type { Actor, Services } from "../core/services.ts";

export async function listKeys(svc: Services, actor: Actor) {
  const rows = await svc.db
    .select()
    .from(schema.apikey)
    .where(eq(schema.apikey.referenceId, actor.userId))
    .orderBy(desc(schema.apikey.createdAt));
  return rows.map((row) => ({ id: row.id, name: row.name, start: row.start, createdAt: row.createdAt.toISOString() }));
}

export async function deleteKey(svc: Services, actor: Actor, id: string) {
  const deleted = await svc.db
    .delete(schema.apikey)
    .where(and(eq(schema.apikey.id, id), eq(schema.apikey.referenceId, actor.userId)))
    .returning();
  if (!deleted.length) throw new T3CloudError("not_found", "No such API key.");
  return { ok: true as const };
}
