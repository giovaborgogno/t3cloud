import { MCP_PEER_LINK_SOFTWARE_ID } from "@t3tools/contracts/auth";
import type { Fleet } from "../../core/fleet.ts";
import { challengeOf, newVerifier } from "../../core/pkce.ts";
import { endpointUrl } from "../../sandbox/endpoint.ts";
import { askSandbox } from "../../sandbox/upstream.ts";
import { LinkFailure } from "./failure.ts";
import { PROTOCOL_VERSION, threadAddress } from "./protocol.ts";

const REDIRECT_URI = "http://127.0.0.1/t3code-peer-link";
const HANDSHAKE_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 4 * 60_000;

interface Session {
  readonly token: string;
  readonly sessionId: string;
  readonly environmentId: string;
}

interface ToolReply {
  readonly result?: { readonly content?: readonly { readonly text?: string }[]; readonly isError?: boolean };
  readonly error?: { readonly message: string };
}

export interface ToolAnswer {
  readonly text: string;
  readonly isError: boolean;
}

const eventStreamJson = (text: string) =>
  text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice("data:".length).trim()).join("");

export class SandboxMcp {
  private readonly sessions = new Map<string, Promise<Session>>();

  constructor(
    private readonly fleet: Fleet,
    readonly ownEnvironmentId: string,
  ) {
    fleet.onThreadGone((threadId) => this.sessions.delete(threadId));
  }

  private async open(threadId: string): Promise<Session> {
    const { endpoint, token: ownToken } = await this.fleet.endpointFor(threadId);
    const send = async (path: string, init: RequestInit) => {
      const response = await askSandbox(endpointUrl(endpoint, path), {
        ...init,
        headers: { ...endpoint.headers, ...(init.headers as Record<string, string>) },
        signal: AbortSignal.timeout(HANDSHAKE_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`the sandbox answered ${response.status} to ${path}`);
      return response;
    };
    const json = async <Answer>(path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await send(path, body === undefined
        ? { headers }
        : { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      return (await response.json()) as Answer;
    };
    const [{ issuer }, { environmentId }, { credential }, client] = await Promise.all([
      json<{ issuer: string }>("/.well-known/oauth-authorization-server"),
      json<{ environmentId: string }>("/.well-known/t3/environment"),
      json<{ credential: string }>("/api/auth/pairing-token", { access: "full-access", purpose: "peer-link", label: "t3cloud" }, { authorization: `Bearer ${ownToken}` }),
      json<{ client_id: string }>("/oauth/mcp/register", { client_name: "t3cloud", redirect_uris: [REDIRECT_URI], software_id: MCP_PEER_LINK_SOFTWARE_ID }),
    ]);
    const resource = `${issuer.replace(/\/+$/, "")}/mcp`;
    const verifier = newVerifier();
    const { redirectTo } = await json<{ redirectTo: string }>("/oauth/mcp/decision", {
      authorization: {
        response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT_URI, resource,
        code_challenge: challengeOf(verifier), code_challenge_method: "S256", state: "t3cloud",
      },
      decision: { _tag: "pairing-code", access: "full-access", code: credential },
    });
    const answer = new URL(redirectTo).searchParams;
    const code = answer.get("code");
    if (!code) throw new Error(`the sandbox refused the link: ${answer.get("error_description") ?? "no code"}`);
    const granted = await send("/oauth/mcp/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: client.client_id, code_verifier: verifier, resource }).toString(),
    });
    const { access_token: token } = (await granted.json()) as { access_token: string };
    const headers = { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json" };
    const initialized = await send("/mcp", {
      method: "POST", headers,
      body: JSON.stringify({
        jsonrpc: "2.0", id: 0, method: "initialize",
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "t3cloud", version: "1" } },
      }),
    });
    const sessionId = initialized.headers.get("mcp-session-id");
    await initialized.body?.cancel();
    if (!sessionId) throw new Error("the sandbox started no MCP session");
    await send("/mcp", {
      method: "POST",
      headers: { ...headers, "mcp-session-id": sessionId, "mcp-protocol-version": PROTOCOL_VERSION },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    return { token, sessionId, environmentId };
  }

  private session(threadId: string) {
    const known = this.sessions.get(threadId);
    if (known) return known;
    const opening = this.open(threadId);
    this.sessions.set(threadId, opening);
    opening.catch(() => this.sessions.get(threadId) === opening && this.sessions.delete(threadId));
    return opening;
  }

  private async post(threadId: string, tool: string, input: unknown, headers: Record<string, string>) {
    const { endpoint } = await this.fleet.endpointFor(threadId);
    const session = await this.session(threadId);
    const response = await askSandbox(endpointUrl(endpoint, "/mcp"), {
      method: "POST",
      headers: {
        ...endpoint.headers, ...headers,
        authorization: `Bearer ${session.token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-session-id": session.sessionId,
        "mcp-protocol-version": PROTOCOL_VERSION,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: input } }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    return { response, session };
  }

  async call(threadId: string, tool: string, input: unknown, headers: Record<string, string>): Promise<ToolAnswer> {
    let { response, session } = await this.post(threadId, tool, input, headers);
    if (response.status === 401 || response.status === 404) {
      await response.body?.cancel();
      this.sessions.delete(threadId);
      ({ response, session } = await this.post(threadId, tool, input, headers));
    }
    const text = await response.text();
    if (!response.ok) throw new LinkFailure("orchestration_error", `The thread's sandbox answered HTTP ${response.status}.`);
    const reply = JSON.parse(response.headers.get("content-type")?.includes("text/event-stream") ? eventStreamJson(text) : text) as ToolReply;
    if (reply.error) throw new LinkFailure("invalid_request", reply.error.message);
    const answer = (reply.result?.content ?? []).map((part) => part.text ?? "").join("");
    return {
      text: answer.replaceAll(threadAddress(session.environmentId), threadAddress(this.ownEnvironmentId)),
      isError: reply.result?.isError === true,
    };
  }
}
