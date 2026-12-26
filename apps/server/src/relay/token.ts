import { and, eq, inArray } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import { signer } from "../core/oauth-clients.ts";
import type { Services } from "../core/services.ts";

export const MODEL_TOKEN_PREFIX = "t3cloud_model_";

export interface RelayedSandbox {
  readonly organizationId: string;
  readonly sandboxId: string;
}

const modelSigner = (svc: Services) => signer("t3cloud-model-relay", svc.config.masterKey);

export const modelToken = (svc: Services, { organizationId, sandboxId }: RelayedSandbox) =>
  `${MODEL_TOKEN_PREFIX}${modelSigner(svc).seal(JSON.stringify([organizationId, sandboxId]))}`;

export function sentModelToken(headers: Headers) {
  const sent = [headers.get("x-api-key"), /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "")?.[1]];
  return sent.find((value) => value?.startsWith(MODEL_TOKEN_PREFIX)) ?? null;
}

export async function relayedSandbox(svc: Services, token: string): Promise<RelayedSandbox | null> {
  const payload = modelSigner(svc).open(token.slice(MODEL_TOKEN_PREFIX.length));
  if (payload === null) return null;
  const [organizationId, sandboxId] = JSON.parse(payload) as [string, string];
  const { sandbox, thread, member } = schema;
  const [running] = await svc.db.select({ threadId: sandbox.threadId, memberId: member.id }).from(sandbox)
    .leftJoin(thread, eq(thread.id, sandbox.threadId))
    .leftJoin(member, and(eq(member.userId, thread.ownerUserId), eq(member.organizationId, sandbox.organizationId)))
    .where(and(eq(sandbox.id, sandboxId), eq(sandbox.organizationId, organizationId), inArray(sandbox.state, ["starting", "awake"])));
  if (!running || (running.threadId && !running.memberId)) return null;
  return { organizationId, sandboxId };
}
