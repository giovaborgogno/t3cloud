import { and, eq, gt, isNotNull, isNull } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import type { LinkAccess } from "@t3cloud/db/schema";
import type { Services } from "../core/services.ts";
import { hashToken, newToken } from "../core/usecases.ts";
import type { GatewaySession } from "./rpc.ts";

const CONNECTION_TTL_MS = 30 * 24 * 60 * 60_000;
const LINK_RENEWAL_STEP_MS = 24 * 60 * 60_000;
const LAST_SEEN_STEP_MS = 60_000;

export type ConnectionSession = GatewaySession & { readonly expiresAt: Date };
export type LinkSession = ConnectionSession & { readonly access: LinkAccess; readonly label: string };

export async function claimPairingCode(svc: Services, code: string) {
  if (!code) return null;
  const { pairingToken } = schema;
  const [claimed] = await svc.db
    .update(pairingToken)
    .set({ usedAt: new Date() })
    .where(and(eq(pairingToken.tokenHash, hashToken(code)), isNull(pairingToken.usedAt), gt(pairingToken.expiresAt, new Date())))
    .returning();
  return claimed ?? null;
}

export async function openConnection(
  svc: Services,
  prefix: string,
  values: Omit<typeof schema.connection.$inferInsert, "tokenHash" | "expiresAt">,
) {
  const token = newToken(prefix);
  await svc.db.insert(schema.connection).values({ ...values, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + CONNECTION_TTL_MS) });
  return { token, expiresIn: Math.floor(CONNECTION_TTL_MS / 1000) };
}

async function connectionFor(svc: Services, token: string, kind: "client" | "link") {
  const { connection, member } = schema;
  const [found] = await svc.db
    .select({ connection })
    .from(connection)
    .innerJoin(member, and(eq(member.userId, connection.userId), eq(member.organizationId, connection.organizationId)))
    .where(
      and(
        eq(connection.tokenHash, hashToken(token)),
        isNull(connection.revokedAt),
        gt(connection.expiresAt, new Date()),
        kind === "link" ? isNotNull(connection.linkAccess) : isNull(connection.linkAccess),
      ),
    );
  if (!found) return null;
  const row = found.connection;
  const now = Date.now();
  const seen = !row.lastSeenAt || now - row.lastSeenAt.getTime() > LAST_SEEN_STEP_MS;
  const renewed = new Date(now + CONNECTION_TTL_MS);
  const renew = kind === "link" && renewed.getTime() - row.expiresAt.getTime() > LINK_RENEWAL_STEP_MS;
  if (seen || renew)
    await svc.db
      .update(connection)
      .set({ lastSeenAt: new Date(now), ...(renew ? { expiresAt: renewed } : {}) })
      .where(eq(connection.id, row.id));
  return { ...row, expiresAt: renew ? renewed : row.expiresAt };
}

export async function clientSession(svc: Services, token: string): Promise<ConnectionSession | null> {
  const row = await connectionFor(svc, token, "client");
  return row && { userId: row.userId, organizationId: row.organizationId, connectionId: row.id, expiresAt: row.expiresAt };
}

export async function linkSession(svc: Services, token: string): Promise<LinkSession | null> {
  const row = await connectionFor(svc, token, "link");
  return row && {
    userId: row.userId,
    organizationId: row.organizationId,
    connectionId: row.id,
    expiresAt: row.expiresAt,
    access: row.linkAccess!,
    label: row.clientLabel ?? "T3 Code",
  };
}
