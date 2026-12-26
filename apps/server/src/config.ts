import { existsSync } from "node:fs";
import { isLoopback, isSandboxProviderId, SANDBOX_PROVIDER_IDS, SANDBOX_PROVIDERS, type SandboxProviderId } from "@t3cloud/contract";

const BUILT_WEB = new URL("../../web/dist", import.meta.url).pathname;

const T3_VERSION = "0.1.18-nightly.20261223.6701";

export type DeploymentCredentials = Partial<Record<SandboxProviderId, Readonly<Record<string, string>>>>;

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
  readonly sandboxProvider: SandboxProviderId | "local";
  readonly personalProviders: boolean;
  readonly deploymentCredentials: DeploymentCredentials;
  readonly imageBase: string;
  readonly localSandboxBase: string;
  readonly t3Version: string;
  readonly webRoot: string | null;
  readonly clientIpHeader: string | null;
  readonly prewarm: boolean;
  readonly t3ConnectUrl: string;
}

const pair = (id: string | undefined, secret: string | undefined) =>
  id && secret ? { clientId: id, clientSecret: secret } : null;

function readSandboxProvider(value: string | undefined): Config["sandboxProvider"] {
  const provider = value?.trim() || "e2b";
  if (provider === "local" || isSandboxProviderId(provider)) return provider;
  throw new Error(`T3CLOUD_SANDBOX must be local or one of ${SANDBOX_PROVIDER_IDS.join(", ")}.`);
}

function readSandboxCredentials(env: Record<string, string | undefined>): DeploymentCredentials {
  const read = SANDBOX_PROVIDER_IDS.map((id) => [
    id, SANDBOX_PROVIDERS[id].credentials.map((field) => [field.name, env[field.env]?.trim() ?? ""] as const),
  ] as const);
  return Object.fromEntries(read.filter(([, values]) => values.every(([, value]) => value)).map(([id, values]) => [id, Object.fromEntries(values)]));
}

function readT3ConnectUrl(value: string | undefined) {
  const url = (value?.trim() || "https://relay.t3.codes").replace(/\/+$/, "");
  if (!URL.canParse(url) || (!url.startsWith("https://") && !isLoopback(url))) throw new Error("Set T3CLOUD_T3_CONNECT_URL to an HTTPS URL. HTTP is allowed on localhost.");
  return url;
}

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
  const sandboxProvider = readSandboxProvider(env.T3CLOUD_SANDBOX);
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
    sandboxProvider,
    personalProviders: env.T3CLOUD_PERSONAL_PROVIDERS === "1",
    deploymentCredentials: readSandboxCredentials(env),
    imageBase: env.T3CLOUD_E2B_TEMPLATE ?? `t3cloud-t3-${T3_VERSION.replace(/[^a-z0-9]+/g, "-")}`,
    localSandboxBase: env.T3CLOUD_LOCAL_SANDBOX_DIR ?? "/tmp/t3cloud-local-sandboxes",
    t3Version: T3_VERSION,
    prewarm: env.T3CLOUD_PREWARM !== "0",
    t3ConnectUrl: readT3ConnectUrl(env.T3CLOUD_T3_CONNECT_URL),
    webRoot: env.T3CLOUD_WEB_ROOT ?? (existsSync(BUILT_WEB) ? BUILT_WEB : null),
    clientIpHeader: env.T3CLOUD_CLIENT_IP_HEADER?.trim() || (env.RAILWAY_ENVIRONMENT_ID ? "x-real-ip" : null),
  };
}
