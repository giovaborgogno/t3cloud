import type { accountSetSandboxKey, InputOf, OutputOf, accountSandboxProviders } from "@t3cloud/contract";

export type Provider = OutputOf<typeof accountSandboxProviders>[number];
type KeyInput = InputOf<typeof accountSetSandboxKey>;

export function keyInput(provider: Provider, values: Readonly<Record<string, string>>): KeyInput | null {
  const filled = provider.credentials.map(({ name }) => [name, (values[name] ?? "").trim()] as const);
  const complete = filled.length > 0 && filled.every(([name, value]) => value.length >= (name === "apiKey" ? 8 : 1));
  return complete ? { ...(Object.fromEntries(filled) as { apiKey: string }), provider: provider.id } : null;
}

export const providerLabel = ({ name, tested }: Pick<Provider, "name" | "tested">) => (tested ? name : `${name} (experimental)`);
