import type { accountSetSandboxKey, InputOf, OutputOf, accountSandboxProviders } from "@t3cloud/contract";

export type Provider = OutputOf<typeof accountSandboxProviders>[number];
type KeyInput = InputOf<typeof accountSetSandboxKey>;

export function keyInput(provider: Provider, values: Readonly<Record<string, string>>): KeyInput | null {
  const filled = provider.credentials.map(({ name }) => [name, (values[name] ?? "").trim()] as const);
  const complete = filled.length > 0 && filled.every(([name, value]) => value.length >= (name === "apiKey" ? 8 : 1));
  return complete ? { ...(Object.fromEntries(filled) as { apiKey: string }), provider: provider.id } : null;
}

export function warningsFor(provider: Provider) {
  return [
    ...(provider.tested ? [] : [`Experimental: nobody has run t3cloud on ${provider.name}'s real service yet.`]),
    ...(provider.preview === "public" ? ["Sandbox URLs are public. T3 Code's own sign-in is what protects them."] : []),
    ...(provider.network === "open" ? ["Environments cannot limit which hosts a sandbox reaches."] : []),
    ...(provider.network === "names" ? ["Allowed hosts must be exact names, without wildcards."] : []),
    ...(provider.sleep === "disk" ? ["A sleeping sandbox keeps its files but not its running processes."] : []),
    ...provider.notes,
  ];
}

export const largestOf = ({ largest }: Provider) => `Up to ${largest.cpus} vCPUs and ${largest.memoryGb} GB of memory`;
