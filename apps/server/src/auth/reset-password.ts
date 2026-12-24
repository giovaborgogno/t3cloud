import { randomBytes } from "node:crypto";
import { openDatabase, type Database } from "@t3cloud/db";
import { apikey, connection, pairingToken } from "@t3cloud/db/schema";
import { eq } from "drizzle-orm";
import { readConfig } from "../config.ts";
import { makeAuth, type Auth } from "./auth.ts";

export async function resetPassword(auth: Auth, db: Database, email: string) {
  const { internalAdapter, password } = await auth.$context;
  const found = await internalAdapter.findUserByEmail(email.trim().toLowerCase(), { includeAccounts: true });
  if (!found?.accounts.some((account) => account.providerId === "credential")) return null;
  const replacement = randomBytes(12).toString("base64url");
  await internalAdapter.updatePassword(found.user.id, await password.hash(replacement));
  await internalAdapter.deleteUserSessions(found.user.id);
  await db.delete(apikey).where(eq(apikey.referenceId, found.user.id));
  await db.delete(pairingToken).where(eq(pairingToken.userId, found.user.id));
  await db.delete(connection).where(eq(connection.userId, found.user.id));
  return replacement;
}

if (import.meta.main) {
  const email = process.argv[2];
  if (!email) throw new Error("Usage: bun apps/server/src/auth/reset-password.ts <email>");
  const config = readConfig();
  const db = openDatabase(config.databaseUrl);
  const replacement = await resetPassword(makeAuth(config, db, { onUserCreated: async () => undefined }), db, email);
  await db.$client.close();
  console.log(replacement ? `New password for ${email}: ${replacement}\nAPI keys and T3 Code connections were removed. Restart t3cloud to close the ones that are open.` : `${email} has no password on this t3cloud.`);
  process.exit(replacement ? 0 : 1);
}
