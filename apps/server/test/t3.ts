import * as Schema from "effect/Schema";
import * as RpcSchema from "effect/rpc/RpcSchema";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Ops from "@t3cloud/contract";
import type { Harness, Member } from "./harness.ts";
import { RawRpc } from "./rpc.ts";

export async function pair(harness: Harness, member: Member) {
  const pairing = await member.client.call(Ops.connectionsCreate, {});
  const response = await fetch(`${harness.url}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: pairing.code,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      client_label: "test",
    }),
  });
  if (!response.ok) throw new Error(`pairing failed: ${response.status}`);
  const token = ((await response.json()) as { access_token: string }).access_token;
  return { token, code: pairing.code };
}

export async function ticket(harness: Harness, token: string) {
  const response = await fetch(`${harness.url}/api/auth/websocket-ticket/rpc`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: (await response.json()) as { ticket: string } };
}

export async function openRpc(harness: Harness, token: string) {
  const { body } = await ticket(harness, token);
  return RawRpc.open(`${harness.url.replace("http", "ws")}/ws?wsTicket=${body.ticket}&orchestrationProtocol=2`);
}

export async function readyEnvironment(member: Member, name: string, input: Partial<Ops.InputOf<typeof Ops.environmentsCreate>> = {}) {
  const { id } = await member.client.call(Ops.environmentsCreate, { name, ...input });
  return whenReady(member, id);
}

export async function whenReady(member: Member, id: string) {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const environment = await member.client.call(Ops.environmentsGet, { id });
    if (environment.readyBuild) return environment;
    if (environment.build?.status === "failed") throw new Error(`build failed: ${environment.build.error}`);
    if (Date.now() > deadline) throw new Error("build did not finish");
    await Bun.sleep(200);
  }
}

export function launchPayload(projectId: string, threadId: string = crypto.randomUUID()) {
  return {
    commandId: crypto.randomUUID(),
    threadId,
    projectId,
    title: "test thread",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    workspaceStrategy: { type: "root" },
  };
}

const rpcs = (WsRpcGroup as unknown as { requests: Map<string, { successSchema: Schema.Top }> }).requests;

export function decodes(tag: string, value: unknown) {
  const { successSchema } = rpcs.get(tag)!;
  const schema = RpcSchema.isStreamSchema(successSchema) ? (successSchema as unknown as { success: Schema.Top }).success : successSchema;
  Schema.decodeUnknownSync(Schema.toCodecJson(schema) as unknown as Schema.Codec<unknown, unknown>)(value);
}

export async function attach(harness: Harness, rpc: RawRpc, bytes: Uint8Array<ArrayBuffer>, file: { type?: "image" | "file"; name: string; mimeType: string }) {
  const minted = await rpc.call("attachments.createUploadUrl", { ...file, sizeBytes: bytes.byteLength });
  const { attachmentId, relativeUrl } = minted.exit!.value as { attachmentId: string; relativeUrl: string };
  const response = await fetch(`${harness.url}${relativeUrl}`, { method: "POST", headers: { "content-type": file.mimeType }, body: bytes });
  return { url: relativeUrl, response, attachment: { type: "image" as const, ...file, id: attachmentId, sizeBytes: bytes.byteLength } };
}
