import type { Services } from "../core/services.ts";
import { installScripts } from "../sandbox/commands.ts";
import type { SandboxAccount } from "../sandbox/provider.ts";
import { shellQuote } from "../sandbox/shell-quote.ts";
import { MODEL_PROVIDER_IDS, MODEL_PROVIDERS, MODELS_PATH, type ModelProvider } from "./providers.ts";
import { MODEL_TOKEN_PREFIX, modelToken } from "./token.ts";

const OPENCODE_CONFIG = "OPENCODE_CONFIG_CONTENT";

type Launched = "claude" | "codex";
const LAUNCHER_OF: Partial<Record<ModelProvider, Launched>> = { anthropic: "claude", openai: "codex" };
const realBinary = (name: Launched) => `T3CLOUD_RELAY_${name.toUpperCase()}`;

const launcher = (name: Launched, body: readonly string[]) => [
  "#!/bin/sh",
  `if [ -z "$${realBinary(name)}" ]; then echo "Could not find ${name} on the sandbox PATH." >&2; exit 127; fi`,
  ...body,
  `exec "$${realBinary(name)}" "$@"`,
].join("\n");

const claudeLauncher = (baseUrl: string) => launcher("claude", [
  'case "$ANTHROPIC_API_KEY" in',
  `  ${MODEL_TOKEN_PREFIX}*) export ANTHROPIC_BASE_URL="\${ANTHROPIC_BASE_URL:-"${baseUrl}"}" ;;`,
  `  *) if [ "$ANTHROPIC_BASE_URL" = ${shellQuote(baseUrl)} ]; then unset ANTHROPIC_BASE_URL; fi ;;`,
  "esac",
]);

const codexLauncher = (baseUrl: string) => launcher("codex", [
  'home="${CODEX_HOME:-$HOME/.codex}"',
  "relayed() {",
  `  case "$OPENAI_API_KEY" in ${MODEL_TOKEN_PREFIX}*) ;; *) return 1 ;; esac`,
  `  if [ -s "$home/auth.json" ] && ! grep -q ${MODEL_TOKEN_PREFIX} "$home/auth.json"; then return 1; fi`,
  `  ! grep -qsE '^[[:space:]]*(model_provider|openai_base_url)[[:space:]]*=' "$home/config.toml"`,
  "}",
  "if relayed; then",
  `  set -- -c 'model_provider="t3cloud"' -c ${shellQuote(
    `model_providers.t3cloud={name="OpenAI",base_url=${JSON.stringify(baseUrl)},env_key="OPENAI_API_KEY",wire_api="responses",supports_websockets=false}`,
  )} "$@"`,
  "fi",
]);

export function relayable(env: Readonly<Record<string, string>>, fromOrganization: ReadonlySet<string>) {
  return MODEL_PROVIDER_IDS.filter((id) => {
    const { key, baseUrl } = MODEL_PROVIDERS[id];
    return fromOrganization.has(key) && env[baseUrl] === undefined && !(id === "openrouter" && env[OPENCODE_CONFIG] !== undefined);
  });
}

export function relayedEnv(env: Readonly<Record<string, string>>, providers: readonly ModelProvider[], publicUrl: string, token: string) {
  const values = { ...env };
  const opencode: Record<string, unknown> = {};
  for (const id of providers) {
    const { key, baseUrl, basePath, sdkPath } = MODEL_PROVIDERS[id];
    const relay = `${publicUrl}${MODELS_PATH}${id}`;
    values[key] = token;
    values[baseUrl] = relay + basePath;
    opencode[id] = { options: { baseURL: relay + sdkPath } };
  }
  if (env[OPENCODE_CONFIG] === undefined) values[OPENCODE_CONFIG] = JSON.stringify({ provider: opencode });
  return values;
}

export const relayDir = (root: string) => `${root}/relay`;

export const forgetRelay = (root: string) =>
  `rm -rf ${shellQuote(relayDir(root))}; codex="\${CODEX_HOME:-$HOME/.codex}/auth.json"; if grep -qs ${MODEL_TOKEN_PREFIX} "$codex"; then rm -f "$codex"; fi`;

export interface SandboxModels {
  readonly env: Record<string, string>;
  readonly profile: string;
  readonly token: string | null;
  readonly unrelayed: boolean;
}

export async function setUpModels(svc: Services, account: SandboxAccount, sandbox: {
  readonly id: string;
  readonly organizationId: string;
  readonly ref: string;
  readonly env: Record<string, string>;
  readonly fromOrganization: ReadonlySet<string>;
  readonly ownClaude: boolean;
  readonly reaches: () => Promise<boolean>;
}): Promise<SandboxModels> {
  const { id, organizationId, ref, env, fromOrganization } = sandbox;
  const providers = relayable(env, fromOrganization);
  if (!providers.length) return { env, profile: "", token: null, unrelayed: false };
  if (!(await sandbox.reaches())) return { env, profile: "", token: null, unrelayed: true };
  const token = modelToken(svc, { organizationId, sandboxId: id });
  const { publicUrl } = svc.config;
  const values = relayedEnv(env, providers, publicUrl, token);
  if (sandbox.ownClaude && providers.includes("anthropic")) delete values[MODEL_PROVIDERS.anthropic.baseUrl];
  const scripts: Record<string, string> = {};
  for (const provider of providers) {
    const name = LAUNCHER_OF[provider];
    const baseUrl = `${publicUrl}${MODELS_PATH}${provider}${MODEL_PROVIDERS[provider].basePath}`;
    if (name) scripts[name] = name === "claude" ? claudeLauncher(baseUrl) : codexLauncher(baseUrl);
  }
  const names = Object.keys(scripts) as Launched[];
  if (!names.length) return { env: values, profile: "", token, unrelayed: false };
  const dir = relayDir(svc.provider.root(account, ref));
  await installScripts(svc.provider, account, ref, dir, scripts);
  const withoutLaunchers = `PATH="$(printf %s "$PATH" | sed ${shellQuote(`s|${dir}:||g`)})"`;
  const profile = names.map((name) => `export ${realBinary(name)}="\${${realBinary(name)}:-$(${withoutLaunchers}; command -v ${name})}"\n`).join("") +
    `export PATH=${shellQuote(dir)}:"$PATH"\n`;
  return { env: values, profile, token, unrelayed: false };
}
