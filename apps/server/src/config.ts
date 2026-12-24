import { existsSync } from "node:fs";

const BUILT_WEB = new URL("../../web/dist", import.meta.url).pathname;

const T3_VERSION = "0.1.18-nightly.20261223.6701";

export interface Config {
  readonly port: number;
  readonly publicUrl: string;
  readonly databaseUrl: string;
  readonly masterKey: string | undefined;
  readonly signup: "closed" | "open";
  readonly allowedEmails: readonly string[];
  readonly devLogin: boolean;
  readonly passwordLogin: boolean;
  readonly google: { clientId: string; clientSecret: string } | null;
  readonly github: { clientId: string; clientSecret: string } | null;
  readonly githubAppVisibility: "private" | "public";
  readonly githubApp: { clientId: string; clientSecret: string; privateKey: string } | null;
  readonly sandboxProvider: "e2b" | "local";
  readonly personalProviders: boolean;
  readonly deploymentE2bKey: string | null;
  readonly e2bTemplate: string;
  readonly localSandboxBase: string;
  readonly t3Version: string;
  readonly webRoot: string | null;
  readonly clientIpHeader: string | null;
}

const pair = (id: string | undefined, secret: string | undefined) =>
  id && secret ? { clientId: id, clientSecret: secret } : null;

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  const port = Number(env.PORT ?? 8787);
  const githubAppVisibility = env.T3CLOUD_GITHUB_APP_VISIBILITY?.trim() || "private";
  if (githubAppVisibility !== "public" && githubAppVisibility !== "private")
    throw new Error("T3CLOUD_GITHUB_APP_VISIBILITY must be private or public.");
  const [appClientId, appClientSecret, appPrivateKey] = [
    env.T3CLOUD_GITHUB_APP_CLIENT_ID, env.T3CLOUD_GITHUB_APP_CLIENT_SECRET, env.T3CLOUD_GITHUB_APP_PRIVATE_KEY,
  ].map((value) => value?.trim() || undefined);
  if ((appClientId || appClientSecret || appPrivateKey) && !(appClientId && appClientSecret && appPrivateKey))
    throw new Error("Set T3CLOUD_GITHUB_APP_CLIENT_ID, T3CLOUD_GITHUB_APP_CLIENT_SECRET and T3CLOUD_GITHUB_APP_PRIVATE_KEY together.");
  return {
    githubAppVisibility,
    githubApp: appClientId && appClientSecret && appPrivateKey
      ? { clientId: appClientId, clientSecret: appClientSecret, privateKey: appPrivateKey.replaceAll("\\n", "\n") }
      : null,
    port,
    publicUrl: (env.T3CLOUD_URL ?? `http://localhost:${port}`).replace(/\/+$/, ""),
    databaseUrl: env.DATABASE_URL ?? "postgres://t3cloud:t3cloud@127.0.0.1:5433/t3cloud",
    masterKey: env.T3CLOUD_MASTER_KEY,
    signup: env.T3CLOUD_SIGNUP === "open" ? "open" : "closed",
    allowedEmails: (env.T3CLOUD_ALLOWED_EMAILS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
    devLogin: env.T3CLOUD_DEV_LOGIN === "1",
    passwordLogin: env.T3CLOUD_PASSWORD_LOGIN === "1",
    google: pair(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET),
    github: pair(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET),
    sandboxProvider: env.T3CLOUD_SANDBOX === "local" ? "local" : "e2b",
    personalProviders: env.T3CLOUD_PERSONAL_PROVIDERS === "1",
    deploymentE2bKey: env.E2B_API_KEY || null,
    e2bTemplate: env.T3CLOUD_E2B_TEMPLATE ?? `t3cloud-t3-${T3_VERSION.replace(/[^a-z0-9]+/g, "-")}`,
    localSandboxBase: env.T3CLOUD_LOCAL_SANDBOX_DIR ?? "/tmp/t3cloud-local-sandboxes",
    t3Version: T3_VERSION,
    webRoot: env.T3CLOUD_WEB_ROOT ?? (existsSync(BUILT_WEB) ? BUILT_WEB : null),
    clientIpHeader: env.T3CLOUD_CLIENT_IP_HEADER?.trim() || (env.RAILWAY_ENVIRONMENT_ID ? "x-real-ip" : null),
  };
}
