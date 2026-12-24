import { T3CloudError } from "@t3cloud/contract";
import type { Handlers } from "../api/handlers.ts";
import { resolveActor } from "../auth/actor.ts";
import type { Auth } from "../auth/auth.ts";
import type { Approvals } from "../core/approvals.ts";
import type { Fleet } from "../core/fleet.ts";
import type { Services } from "../core/services.ts";
import type { AgentOAuth } from "./oauth.ts";
import { McpProtocol } from "./protocol.ts";
import { THREAD_TOKEN_PREFIX, threadCaller } from "./thread-token.ts";
import { threadTools } from "./thread-tools.ts";
import { personTools, type ToolSet } from "./tools.ts";

export class McpServer {
  private readonly protocol: McpProtocol;

  constructor(
    private readonly svc: Services,
    private readonly auth: Auth,
    private readonly fleet: Fleet,
    private readonly approvals: Approvals,
    private readonly handlers: Handlers,
    readonly oauth: AgentOAuth,
  ) {
    this.protocol = new McpProtocol(svc.config.t3Version);
  }

  private async callerOf(request: Request): Promise<{ id: string; tools: ToolSet }> {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (token?.startsWith(THREAD_TOKEN_PREFIX)) {
      const caller = await threadCaller(this.svc, token);
      if (!caller) throw new T3CloudError("unauthenticated", "This thread is gone.");
      return { id: `thread:${caller.threadId}`, tools: threadTools(this.handlers, this.fleet, this.approvals, caller) };
    }
    if (!token && !request.headers.has("x-api-key")) throw new T3CloudError("unauthenticated", "Sign in, or send an API key.");
    const actor = await resolveActor(this.auth, this.svc.db, request);
    return { id: `person:${actor.userId}`, tools: personTools(this.handlers, actor) };
  }

  async handle(request: Request): Promise<Response> {
    if (request.headers.has("origin")) return new Response(null, { status: 403 });
    try {
      const { id, tools } = await this.callerOf(request);
      return await this.protocol.handle(request, id, tools);
    } catch (error) {
      if (!(error instanceof T3CloudError)) throw error;
      return Response.json(error.toBody(), {
        status: error.status,
        headers: { "cache-control": "no-store", ...(error.status === 401 ? { "www-authenticate": this.oauth.challenge() } : {}) },
      });
    }
  }
}
