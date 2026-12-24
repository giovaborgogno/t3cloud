import { isBuilding } from "./build.ts";
import type { Environment, EnvironmentSummary, OutputOf, providersList } from "@t3cloud/contract";

export type Agent = OutputOf<typeof providersList>["connected"][number];

export const agents = ["codex", "claudeAgent"] as const;
export const apiKeys = { codex: "OPENAI_API_KEY", claudeAgent: "ANTHROPIC_API_KEY" } as const;

export function isDefaultEnvironment(environment: Pick<typeof EnvironmentSummary.Type, "isDefault" | "name">) {
  return environment.isDefault ?? (environment.name === "default");
}

export function isFirstEnvironment(environments: readonly (typeof EnvironmentSummary.Type)[]) {
  const [first] = environments;
  return environments.length === 1 && isDefaultEnvironment(first) && first.threads === 0 && first.repositories.length === 0;
}

export function setupStage(
  configured: boolean,
  environment: Pick<typeof Environment.Type, "providers" | "build">,
  accounts: OutputOf<typeof providersList>,
  credentials: readonly { name: string }[],
  github?: { login: string | null; skipped: boolean },
) {
  if (!configured) return { step: "cloud" } as const;
  const available = agents.filter((agent) => environment.providers.includes(agent));
  const personal = available.find((agent) => accounts.enabled && accounts.connected.includes(agent));
  const manual = available.find((agent) => credentials.some(({ name }) =>
    name === apiKeys[agent] || (agent === "claudeAgent" && name === "CLAUDE_CODE_OAUTH_TOKEN"),
  ));
  const provider = personal ?? manual;
  if (!provider) return { step: "agent", available } as const;
  if (github && !github.login && !github.skipped && !credentials.some(({ name }) => name === "GITHUB_TOKEN"))
    return { step: "github", provider, personal: Boolean(personal) } as const;
  const build = environment.build ?? null;
  const step = build?.status === "ready" ? "ready" : isBuilding(build) ? "building" : "retry";
  return { step, provider, personal: Boolean(personal) } as const;
}
