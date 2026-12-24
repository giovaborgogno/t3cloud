import { mcpServerTransportSummary } from "@t3tools/contracts/agentTools";
import { ProviderMcpSignInError } from "@t3tools/contracts/provider";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { Fleet } from "../core/fleet.ts";
import { McpSignInFailed, grantKey, type McpSignInStatus } from "../core/mcp-sign-in.ts";
import { serverOverrides, serversIn, type McpServer } from "../core/mcp-servers.ts";
import type { GatewaySession } from "./rpc.ts";

const STATUS_WAIT_MS = 10_000;
const PUSH_WAIT_MS = 10_000;
const CHECKS_AT_ONCE = 4;

type Target = { readonly server: string; readonly projectId?: string };

const failed = (server: string, detail: string) => new ProviderMcpSignInError({ server, detail });

export function toSignInError(server: string) {
  return (error: unknown) => {
    if (error instanceof ProviderMcpSignInError) return error;
    if (error instanceof McpSignInFailed) return failed(server, error.message);
    console.error("[t3cloud] an MCP sign-in failed", error);
    return failed(server, `Couldn't sign in to ${server}. Try again.`);
  };
}

function ownServers(settings: ServerSettings, projectId?: string) {
  const own = projectId === undefined ? settings.mcpServers : serverOverrides(settings, projectId);
  return serversIn(settings, projectId).filter(({ name }) => own[name]?.transport);
}

function ownServer(settings: ServerSettings, { server, projectId }: Target) {
  const found = ownServers(settings, projectId).find(({ name }) => name === server);
  if (!found) throw failed(server, `${server} isn't one of this ${projectId === undefined ? "environment" : "project"}'s servers.`);
  return found;
}

const keyOf = ({ name, transport }: Pick<McpServer, "name" | "transport">) => (transport.type === "http" ? grantKey(name, transport.url) : null);

export class McpServers {
  constructor(private readonly fleet: Fleet) {}

  async list(session: GatewaySession, projectId?: string) {
    const servers = ownServers(await this.fleet.settings.read(session), projectId);
    const listed: unknown[] = [];
    for (let at = 0; at < servers.length; at += CHECKS_AT_ONCE)
      listed.push(...await Promise.all(servers.slice(at, at + CHECKS_AT_ONCE).map(async (server) => {
        const unavailable = server.transport.type !== "http" ? "runs-locally"
          : !server.enabled ? "turned-off"
          : this.fleet.mcp.insecure(server) ? "insecure-address" : null;
        const slow = Bun.sleep(STATUS_WAIT_MS).then((): McpSignInStatus => "unreachable");
        return {
          name: server.name,
          summary: mcpServerTransportSummary(server.transport),
          ...(unavailable ? { unavailable } : {}),
          signIn: await Promise.race([this.fleet.mcp.status(session, server), slow]),
        };
      })));
    return { enabled: true, servers: listed, ...(projectId === undefined ? {} : { projectId }) };
  }

  async start(session: GatewaySession, target: Target) {
    const server = ownServer(await this.fleet.settings.read(session), target);
    return { authorizationUrl: await this.fleet.mcp.start(session, server) };
  }

  async complete(session: GatewaySession, target: Target & { readonly callbackUrl: string }) {
    const server = ownServer(await this.fleet.settings.read(session), target);
    return this.finish(session, server, target.callbackUrl);
  }

  private async finish(session: GatewaySession, server: McpServer, callbackUrl: string) {
    await this.fleet.mcp.complete(session, server, callbackUrl);
    const { dismissedMcpSignIns } = await this.fleet.settings.read(session);
    if (dismissedMcpSignIns.includes(server.name))
      await this.fleet.updateSettings(session, { dismissedMcpSignIns: dismissedMcpSignIns.filter((name) => name !== server.name) });
    await this.share(session);
    return { signedInAt: new Date().toISOString() };
  }

  private async share(session: GatewaySession) {
    const shared = this.fleet.refreshMcp(session).catch((error) => console.error("[t3cloud] could not share an MCP sign-in", error));
    await Promise.race([shared, Bun.sleep(PUSH_WAIT_MS)]);
  }

  async signOut(session: GatewaySession, { removingFrom, ...target }: Target & { readonly removingFrom?: string | null }) {
    const settings = await this.fleet.settings.read(session);
    const projectId = removingFrom === undefined ? target.projectId : removingFrom ?? undefined;
    const server = ownServer(settings, { server: target.server, projectId });
    if (removingFrom !== undefined) {
      const others = [null, ...Object.keys(settings.projectSettingsOverrides)].filter((id) => id !== removingFrom)
        .flatMap((id) => ownServers(settings, id ?? undefined));
      if (others.some((other) => keyOf(other) === keyOf(server))) return null;
    }
    await this.fleet.mcp.signOut(session, server);
    await this.share(session);
    return null;
  }

  private async inThread(session: GatewaySession, projectId: string, name: string) {
    const server = serversIn(await this.fleet.settings.read(session), projectId).find((candidate) => candidate.name === name);
    return server && this.fleet.mcp.handles(server) ? server : null;
  }

  async startInThread(session: GatewaySession, projectId: string, name: string) {
    const server = await this.inThread(session, projectId, name);
    if (!server) return null;
    try {
      return { authorizationUrl: await this.fleet.mcp.start(session, server), signedInAt: null };
    } catch (error) {
      if (error instanceof McpSignInFailed && error.noSignIn) return null;
      throw error;
    }
  }

  async completeInThread(session: GatewaySession, projectId: string, name: string, callbackUrl: string) {
    const server = await this.inThread(session, projectId, name);
    return server && this.fleet.mcp.started(session, server) ? this.finish(session, server, callbackUrl) : null;
  }
}
