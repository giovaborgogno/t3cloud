import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { bearer, deviceAuthorization, organization } from "better-auth/plugins";
import { count, lt } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Config } from "../config.ts";
import type { Database } from "@t3cloud/db";
import * as schema from "@t3cloud/db/schema";
import { membership } from "./actor.ts";

export const CLIENT_IP_HEADER = "x-t3cloud-client-ip";
const CLI_CLIENT_ID = "t3cloud-cli";
const FIRST_CLAIM_MS = 10_000;

export interface AuthHooks {
  readonly onUserCreated: (user: { id: string; name: string; email: string }) => Promise<void>;
}

export function makeAuth(config: Config, db: Database, hooks: AuthHooks) {
  const secret = createHash("sha256")
    .update(`better-auth:${config.masterKey ?? ""}`)
    .digest("base64url");
  let firstClaimAt = 0;
  return betterAuth({
    appName: "t3cloud",
    baseURL: config.publicUrl,
    basePath: "/t3cloud/auth",
    secret,
    trustedOrigins: [config.publicUrl],
    advanced: { disableOriginCheck: false, disableCSRFCheck: false, ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    rateLimit: { enabled: !config.devLogin },
    database: drizzleAdapter(db, { provider: "pg", schema }),
    emailAndPassword: { enabled: config.devLogin || config.passwordLogin, autoSignIn: true },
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
          defaultPrefix: "t3cloud_",
          startingCharactersConfig: { charactersLength: 12 },
          rateLimit: { enabled: false },
        },
      ]),
      deviceAuthorization({
        verificationUri: "/device",
        expiresIn: "15m",
        interval: "5s",
        validateClient: (id) => id === CLI_CLIENT_ID,
        onDeviceAuthRequest: async (_, scope) => {
          if (scope) throw new APIError("BAD_REQUEST", { error: "invalid_scope", error_description: "t3cloud has no scopes." });
          await db.delete(schema.deviceCode).where(lt(schema.deviceCode.expiresAt, new Date()));
        },
      }),
      bearer(),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            if (config.signup === "open") return;
            if (config.allowedEmails.length === 0) {
              const [existing] = await db.select({ total: count() }).from(schema.user);
              if ((existing?.total ?? 0) === 0 && Date.now() - firstClaimAt > FIRST_CLAIM_MS) {
                firstClaimAt = Date.now();
                return;
              }
            } else if (config.allowedEmails.includes(user.email.toLowerCase()) && (
              user.emailVerified || config.devLogin || (config.passwordLogin && context?.path === "/sign-up/email")
            )) {
              return;
            }
            throw new APIError("FORBIDDEN", {
              message: "Sign-up is closed. Ask the owner for access.",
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
            const first = await membership(db, session.userId, null);
            if (!first) return;
            return { data: { ...session, activeOrganizationId: first.organizationId } };
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof makeAuth>;
