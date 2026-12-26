export type ModelProvider = "anthropic" | "openai" | "openrouter";

interface RelayedProvider {
  readonly name: string;
  readonly key: string;
  readonly baseUrl: string;
  readonly basePath: string;
  readonly sdkPath: string;
  readonly allowed: readonly RegExp[];
  readonly authorize: (key: string) => readonly [string, string];
}

const bearer = (key: string) => ["authorization", `Bearer ${key}`] as const;

export const MODEL_PROVIDERS: Readonly<Record<ModelProvider, RelayedProvider>> = {
  anthropic: {
    name: "Anthropic",
    key: "ANTHROPIC_API_KEY",
    baseUrl: "ANTHROPIC_BASE_URL",
    basePath: "",
    sdkPath: "/v1",
    allowed: [/^POST \/v1\/messages$/, /^POST \/v1\/messages\/count_tokens$/, /^GET \/v1\/models(\/[\w.:-]+)?$/],
    authorize: (key) => ["x-api-key", key],
  },
  openai: {
    name: "OpenAI",
    key: "OPENAI_API_KEY",
    baseUrl: "OPENAI_BASE_URL",
    basePath: "/v1",
    sdkPath: "/v1",
    allowed: [/^POST \/v1\/responses$/, /^POST \/v1\/responses\/compact$/, /^GET \/v1\/models(\/[\w.:-]+)?$/],
    authorize: bearer,
  },
  openrouter: {
    name: "OpenRouter",
    key: "OPENROUTER_API_KEY",
    baseUrl: "OPENROUTER_BASE_URL",
    basePath: "/v1",
    sdkPath: "/v1",
    allowed: [/^POST \/v1\/chat\/completions$/, /^GET \/v1\/models$/],
    authorize: bearer,
  },
};

export const MODEL_PROVIDER_IDS = Object.keys(MODEL_PROVIDERS) as ModelProvider[];

export type ModelOrigins = Readonly<Record<ModelProvider, string>>;

export const MODEL_ORIGINS: ModelOrigins = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  openrouter: "https://openrouter.ai/api",
};

export const MODELS_PATH = "/t3cloud/models/";

export function relayTarget(path: string) {
  const [, id = "", rest = ""] = /^([a-z]+)(\/.*)$/.exec(path.slice(MODELS_PATH.length)) ?? [];
  const provider = MODEL_PROVIDER_IDS.find((candidate) => candidate === id);
  if (!provider) return null;
  const versioned = provider === "anthropic" && !rest.startsWith("/v1/") ? `/v1${rest}` : rest;
  return { provider, path: versioned };
}
