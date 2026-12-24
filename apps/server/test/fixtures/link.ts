import { createHash, randomBytes } from "node:crypto";
import * as Ops from "@t3cloud/contract";
import type { Harness, Member } from "../harness.ts";

const REDIRECT = "http://127.0.0.1/t3code-peer-link";

export type Answer = Record<string, any>;

export const postJson = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

export async function register(harness: Harness, input: Record<string, unknown> = {}) {
  return postJson(`${harness.url}/oauth/mcp/register`, {
    client_name: "Ana's laptop", redirect_uris: [REDIRECT], software_id: "t3code-peer-link", ...input,
  });
}

export async function approve(harness: Harness, code: string, access: string, input: Record<string, unknown> = {}) {
  const { client_id } = (await (await register(harness)).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const response = await postJson(`${harness.url}/oauth/mcp/decision`, {
    authorization: {
      response_type: "code", client_id, redirect_uri: REDIRECT, resource: `${harness.url}/mcp`, state: "s",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...input,
    },
    decision: { _tag: "pairing-code", access, code },
  });
  const body = (await response.json()) as { redirectTo?: string; message?: string };
  const answer = body.redirectTo ? new URL(body.redirectTo).searchParams : null;
  const token = (overrides: Record<string, string> = {}) => fetch(`${harness.url}/oauth/mcp/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code", code: answer?.get("code") ?? "", redirect_uri: REDIRECT, client_id, code_verifier: verifier,
      resource: `${harness.url}/mcp`, ...overrides,
    }),
  });
  return { status: response.status, body, answer, token };
}

export async function link(harness: Harness, member: Member, access = "full-access") {
  const { code } = await member.client.call(Ops.connectionsCreate, {});
  const approved = await approve(harness, code, access);
  const { access_token: token } = (await (await approved.token()).json()) as { access_token: string };
  return new Linked(harness, token);
}

export class Linked {
  constructor(private readonly harness: Harness, readonly token: string) {}

  post(message: unknown, headers: Record<string, string> = {}) {
    return postJson(`${this.harness.url}/mcp`, message, { authorization: `Bearer ${this.token}`, ...headers });
  }

  async call(name: string, args: Answer = {}, headers: Record<string, string> = {}): Promise<{ ok: boolean; value: Answer }> {
    const response = await this.post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, headers);
    if (!response.ok) throw new Error(`/mcp answered ${response.status}`);
    const { result } = (await response.json()) as { result: { content: { text: string }[]; isError?: boolean } };
    return { ok: !result.isError, value: JSON.parse(result.content[0]!.text) as Answer };
  }

  async refusal(name: string, args: Answer = {}, headers: Record<string, string> = {}) {
    const { ok, value } = await this.call(name, args, headers);
    return ok ? null : (value.code as string);
  }
}
