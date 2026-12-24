import type {
  McpServerConfig,
  McpServerOAuth,
  McpServerProjectOverride,
  McpServerTransport,
  McpServerVariable,
} from "@t3tools/contracts/agentTools";
import type { ServerSettings } from "@t3tools/contracts/settings";

type Entry = McpServerConfig | McpServerProjectOverride;
type Secret = Pick<McpServerVariable, "value" | "sensitive" | "valueRedacted" | "storedAs">;
type Site = { readonly project: string | null; readonly server: string; readonly kind: "env" | "header" | "oauth"; readonly name: string };
type Change = (site: Site, secret: Secret) => Omit<Secret, "storedAs">;

const siteKey = ({ project, server, kind, name }: Site) => JSON.stringify([project, server, kind, name]);

const mapRecord = <Value, Next>(record: Readonly<Record<string, Value>>, change: (value: Value, key: string) => Next) =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, change(value, key)])) as Record<string, Next>;

function mapTransport(transport: McpServerTransport, at: Pick<Site, "project" | "server">, change: Change): McpServerTransport {
  const variables = (kind: "env" | "header", values: readonly McpServerVariable[]) =>
    values.map((variable) => ({ name: variable.name, ...change({ ...at, kind, name: variable.name }, variable) }));
  if (transport.type === "stdio") return { ...transport, env: variables("env", transport.env) };
  const headers = variables("header", transport.headers);
  const secret = transport.oauth?.clientSecret;
  if (!transport.oauth || !secret) return { ...transport, headers };
  const { storedAs, ...rest } = secret;
  const clientSecret = change(
    { ...at, kind: "oauth", name: "clientSecret" },
    storedAs ? { ...rest, storedAs: { server: storedAs.server, variable: "clientSecret" } } : rest,
  );
  return { ...transport, headers, oauth: { ...transport.oauth, clientSecret } as McpServerOAuth };
}

function mapSecrets(settings: ServerSettings, change: Change): ServerSettings {
  const entries = <E extends Entry>(servers: Readonly<Record<string, E>>, project: string | null) =>
    mapRecord(servers, (entry, server) =>
      entry.transport ? { ...entry, transport: mapTransport(entry.transport, { project, server }, change) } : entry);
  return {
    ...settings,
    mcpServers: entries(settings.mcpServers, null),
    projectSettingsOverrides: mapRecord(settings.projectSettingsOverrides, (overrides, project) =>
      overrides.mcpServers ? { ...overrides, mcpServers: entries(overrides.mcpServers, project) } : overrides),
  } as ServerSettings;
}

export function redactMcpSecrets(settings: ServerSettings) {
  return mapSecrets(settings, (_, { value, sensitive }) =>
    sensitive ? { value: "", sensitive, ...(value ? { valueRedacted: true } : {}) } : { value, sensitive });
}

export function keepMcpSecrets(current: ServerSettings, next: ServerSettings) {
  const saved = new Map<string, string>();
  mapSecrets(current, (site, secret) => {
    if (secret.sensitive) saved.set(siteKey(site), secret.value);
    return secret;
  });
  return mapSecrets(next, (site, { value, sensitive, valueRedacted, storedAs }) => {
    if (value || !sensitive || !valueRedacted) return { value, sensitive };
    const from = storedAs ? { ...site, server: storedAs.server, name: storedAs.variable } : site;
    return { value: saved.get(siteKey(from)) ?? "", sensitive };
  });
}

export interface McpServer {
  readonly name: string;
  readonly enabled: boolean;
  readonly transport: McpServerTransport;
  readonly eager: boolean;
}

export const serverOverrides = (settings: ServerSettings, projectId: string): Readonly<Record<string, McpServerProjectOverride>> =>
  (settings.projectSettingsOverrides as Record<string, { mcpServers?: Record<string, McpServerProjectOverride> }>)[projectId]?.mcpServers ?? {};

export function serversIn(settings: ServerSettings, projectId?: string): McpServer[] {
  const servers = new Map<string, McpServer>();
  const eager = (name: string) => settings.eagerMcpServers.includes(name);
  for (const [name, server] of Object.entries(settings.mcpServers)) servers.set(name, { name, ...server, eager: eager(name) });
  for (const [name, own] of Object.entries(projectId ? serverOverrides(settings, projectId) : {})) {
    const inherited = servers.get(name);
    if (own.transport) servers.set(name, { name, enabled: own.enabled, transport: own.transport, eager: own.eager ?? eager(name) });
    else if (inherited) servers.set(name, { ...inherited, enabled: own.enabled });
  }
  return [...servers.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function allServers(settings: ServerSettings): Array<Pick<McpServer, "name" | "transport">> {
  const own = Object.values(settings.projectSettingsOverrides).flatMap((overrides) => Object.entries(overrides.mcpServers ?? {}));
  return [...Object.entries(settings.mcpServers), ...own].flatMap(([name, { transport }]) => (transport ? [{ name, transport }] : []));
}
