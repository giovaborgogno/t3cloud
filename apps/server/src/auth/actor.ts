import { and, eq } from "drizzle-orm";
import { T3CloudError } from "@t3cloud/contract";
import type { Database } from "@t3cloud/db";
import * as schema from "@t3cloud/db/schema";
import type { Actor } from "../core/services.ts";
import type { Auth } from "./auth.ts";

export async function membership(db: Database, userId: string, organizationId: string | null) {
  const rows = await db
    .select({ organizationId: schema.member.organizationId, role: schema.member.role })
    .from(schema.member)
    .where(
      organizationId
        ? and(eq(schema.member.userId, userId), eq(schema.member.organizationId, organizationId))
        : eq(schema.member.userId, userId),
    )
    .orderBy(schema.member.createdAt)
    .limit(1);
  return rows[0] ?? null;
}

export async function isMember(db: Database, organizationId: string, userId: string) {
  return Boolean(await membership(db, userId, organizationId));
}

function apiKeyIn(headers: Headers) {
  return headers.get("x-api-key") ?? /^Bearer\s+(t3cloud_\S+)$/i.exec(headers.get("authorization") ?? "")?.[1] ?? null;
}

export async function resolveActor(auth: Auth, db: Database, request: Request): Promise<Actor> {
  const requested = request.headers.get("x-organization-id");
  const key = apiKeyIn(request.headers);
  let userId: string | null = null;
  let via: Actor["via"] = "session";
  let active: string | null = null;
  if (key) {
    const result = await auth.api.verifyApiKey({ body: { key } }).catch(() => null);
    if (!result?.valid || !result.key) throw new T3CloudError("unauthenticated", "That API key is not valid.");
    userId = result.key.referenceId;
    via = "api-key";
  } else {
    const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
    if (!session) throw new T3CloudError("unauthenticated", "Sign in, or send an API key in x-api-key.");
    userId = session.user.id;
    active = (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
    via = request.headers.get("authorization")?.startsWith("Bearer ") ? "bearer" : "session";
  }
  const found =
    (await membership(db, userId, requested ?? active)) ?? (requested ? null : await membership(db, userId, null));
  if (!found) {
    if (requested) throw new T3CloudError("forbidden", "You are not a member of that organization.");
    throw new T3CloudError("forbidden", "You belong to no organization.");
  }
  return { userId, organizationId: found.organizationId, role: found.role, via };
}
