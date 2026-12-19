import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { bearer, deviceAuthorization, organization } from "better-auth/plugins";
import { asc, count, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Config } from "../config.ts";
import type { Database } from "@berth/db";
import * as schema from "@berth/db/schema";

export interface AuthHooks {
  readonly onUserCreated: (user: { id: string; name: string; email: string }) => Promise<void>;
}

export function makeAuth(config: Config, db: Database, hooks: AuthHooks) {
  const secret = createHash("sha256")
    .update(`better-auth:${config.masterKey ?? ""}`)
    .digest("base64url");
  return betterAuth({
    appName: "berth",
    baseURL: config.publicUrl,
    basePath: "/berth/auth",
    secret,
    trustedOrigins: [config.publicUrl],
    advanced: { disableOriginCheck: false, disableCSRFCheck: false },
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: { enabled: config.devLogin, autoSignIn: true },
    socialProviders: {
      ...(config.google ? { google: config.google } : {}),
      ...(config.github ? { github: config.github } : {}),
    },
    plugins: [
      organization({ allowUserToCreateOrganization: false }),
      apiKey([
        {
          configId: "default",
          references: "user",
          defaultPrefix: "berth_",
          rateLimit: { enabled: false },
        },
      ]),
      deviceAuthorization({ verificationUri: "/device", expiresIn: "15m", interval: "5s" }),
      bearer(),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (config.signup === "open") return;
            if (config.allowedEmails.length === 0) {
              const [existing] = await db.select({ total: count() }).from(schema.user);
              if ((existing?.total ?? 0) === 0) return;
            } else if (config.allowedEmails.includes(user.email.toLowerCase()) && (user.emailVerified || config.devLogin)) {
              return;
            }
            throw new APIError("FORBIDDEN", {
              message: "Sign-up is closed on this berth. Ask its owner to add your email to BERTH_ALLOWED_EMAILS.",
            });
          },
          after: async (user) => {
            await hooks.onUserCreated({ id: user.id, name: user.name, email: user.email });
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            if (session.activeOrganizationId) return;
            const [membership] = await db
              .select({ organizationId: schema.member.organizationId })
              .from(schema.member)
              .where(eq(schema.member.userId, session.userId))
              .orderBy(asc(schema.member.createdAt))
              .limit(1);
            if (!membership) return;
            return { data: { ...session, activeOrganizationId: membership.organizationId } };
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof makeAuth>;
