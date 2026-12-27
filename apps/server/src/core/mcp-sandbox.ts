import type { McpServerTransport } from "@t3tools/contracts/agentTools";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { execOk, placeFiles } from "../sandbox/commands.ts";
import type { SandboxAccount, SandboxProvider } from "../sandbox/provider.ts";
import { shellQuote } from "../sandbox/shell-quote.ts";
import { serversIn, type McpServer } from "./mcp-servers.ts";
import { grantKey, type McpLease, type McpSignIns } from "./mcp-sign-in.ts";

const SERVER_NAME = /^[a-z][a-z0-9_-]{0,47}$/;
const MARK = `"t3cloud":true`;

type Sent = { readonly transport: McpServerTransport; readonly file: { name: string; content: string } | null };

export interface McpBinding {
  readonly reachesServer: boolean;
  readonly hasScreens: boolean;
  renewAt: number;
  names: ReadonlySet<string>;
  sent: ReadonlyMap<string, Sent>;
  files: string;
  patch: string;
}

export interface McpTarget {
  readonly provider: SandboxProvider;
  readonly account: SandboxAccount;
  readonly ref: string;
  readonly root: string;
  readonly push: (patch: ServerSettingsPatch) => Promise<unknown>;
}

const namesFile = (root: string) => `${root}/mcp-servers`;

export const readMcpNames = (root: string) => `head -c 65536 ${shellQuote(namesFile(root))} 2>/dev/null || true`;

export const newMcpBinding = (names: readonly string[], reachesServer = false, hasScreens = false): McpBinding =>
  ({ reachesServer, hasScreens, renewAt: Infinity, names: new Set(names.filter((name) => SERVER_NAME.test(name))), sent: new Map(), files: "[]", patch: "" });

function signedIn(name: string, transport: McpServerTransport, lease: McpLease): Sent {
  const { accessToken, expiresAt, tokenEndpoint, clientId, issuer, url } = lease;
  const grant = { accessToken, expiresAt, tokenEndpoint, clientId, issuer, url, resource: url, configuredClient: true, t3cloud: true };
  return {
    transport: { ...transport, oauth: { clientId, issuer } } as McpServerTransport,
    file: { name: `mcp-client-oauth-${grantKey(name, url)}.bin`, content: JSON.stringify(grant) },
  };
}

function signedOut(transport: McpServerTransport): Sent {
  if (transport.type !== "http" || !transport.oauth) return { transport, file: null };
  const { clientSecret: _, ...oauth } = transport.oauth;
  return { transport: { ...transport, oauth }, file: null };
}

export async function syncMcp(
  signIns: McpSignIns,
  owner: { organizationId: string; userId: string },
  settings: ServerSettings,
  projectId: string,
  binding: McpBinding,
  ownServers: readonly McpServer[],
  { provider, account, ref, root, push }: McpTarget,
) {
  const chosen = serversIn(settings, projectId);
  const added = ownServers.filter((own) => !chosen.some(({ name }) => name === own.name));
  const servers = [...chosen, ...added];
  if (!servers.length && !binding.names.size) return;
  let renewAt = Infinity;
  const sent = new Map(await Promise.all(servers.map(async (server): Promise<[string, Sent]> => {
    const { name, transport } = server;
    if (added.includes(server) || !signIns.handles(server)) return [name, { transport, file: null }];
    try {
      const lease = await signIns.lease(owner, server);
      if (!lease) return [name, signedOut(transport)];
      renewAt = Math.min(renewAt, lease.renewAt);
      return [name, signedIn(name, transport, lease)];
    } catch (error) {
      console.error("[t3cloud] could not renew an MCP sign-in", error);
      renewAt = 0;
      const before = binding.sent.get(name);
      return [name, before?.file ? before : signedOut(transport)];
    }
  })));
  const files = [...sent.values()].flatMap(({ file }) => (file ? [file] : []));
  const names = new Set(sent.keys());
  const removed = [...binding.names].filter((name) => !names.has(name));
  const writeNames = (list: Iterable<string>) => `printf '%s\\n' ${[...list].map(shellQuote).join(" ")} > ${shellQuote(namesFile(root))}`;
  const filesKey = JSON.stringify(files);
  const newNames = [...names].some((name) => !binding.names.has(name));
  if (filesKey !== binding.files || newNames || !binding.patch) {
    const secrets = `${root}/home/userdata/secrets`;
    const settle = [
      `for file in ${shellQuote(secrets)}/mcp-client-oauth-*.bin; do case "\${file##*/}" in ${[...files.map((file) => file.name), "'*'"].join("|")}) ;; ` +
        `*) if grep -q ${shellQuote(MARK)} "$file" 2>/dev/null; then rm -f "$file"; fi ;; esac; done`,
      ...(newNames ? [writeNames(new Set([...binding.names, ...names]))] : []),
    ];
    await placeFiles(provider, account, ref, "write the MCP sign-ins", {
      folders: [secrets],
      files: files.map(({ name, content }) => ({ path: `${secrets}/${name}`, content, mode: 0o600 })),
      then: settle.join(" && "),
    });
    binding.files = filesKey;
    binding.names = new Set([...binding.names, ...names]);
  }
  const patch = {
    mcpServers: Object.fromEntries([
      ...servers.map(({ name, enabled }) => [name, { enabled, transport: sent.get(name)!.transport }] as const),
      ...removed.map((name) => [name, null] as const),
    ]),
    eagerMcpServers: servers.filter(({ eager }) => eager).map(({ name }) => name),
  } as ServerSettingsPatch;
  const patchKey = JSON.stringify(patch);
  if (patchKey !== binding.patch) {
    await push(patch);
    if (removed.length) await execOk(provider, account, ref, "record the MCP servers", names.size ? writeNames(names) : `rm -f ${shellQuote(namesFile(root))}`);
    binding.names = names;
    binding.patch = removed.length ? JSON.stringify({ ...patch, mcpServers: without(patch.mcpServers!, removed) }) : patchKey;
  }
  binding.sent = sent;
  binding.renewAt = renewAt;
}

const without = (record: object, names: readonly string[]) => Object.fromEntries(Object.entries(record).filter(([name]) => !names.includes(name)));
