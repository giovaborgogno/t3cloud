import { eq } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import { membership } from "../auth/actor.ts";
import { signer } from "../core/oauth-clients.ts";
import type { McpServer } from "../core/mcp-servers.ts";
import type { Actor, Services } from "../core/services.ts";

export const THREAD_TOKEN_PREFIX = "t3cloud_thread_";

export interface ThreadCaller {
  readonly actor: Actor;
  readonly threadId: string;
  readonly environmentId: string;
}

const threadSigner = (svc: Services) => signer("t3cloud-thread-tools", svc.config.masterKey);

export const threadToken = (svc: Services, threadId: string) => `${THREAD_TOKEN_PREFIX}${threadSigner(svc).seal(threadId)}`;

export async function threadCaller(svc: Services, token: string): Promise<ThreadCaller | null> {
  const threadId = threadSigner(svc).open(token.slice(THREAD_TOKEN_PREFIX.length));
  if (threadId === null) return null;
  const [thread] = await svc.db.select().from(schema.thread).where(eq(schema.thread.id, threadId));
  const member = thread && (await membership(svc.db, thread.ownerUserId, thread.organizationId));
  if (!member) return null;
  return {
    actor: { userId: thread.ownerUserId, organizationId: thread.organizationId, role: member.role, via: "api-key" },
    threadId,
    environmentId: thread.environmentId,
  };
}

export const threadToolsServer = (svc: Services, threadId: string): McpServer => ({
  name: "t3cloud",
  enabled: true,
  eager: false,
  transport: {
    type: "http",
    url: `${svc.config.publicUrl}/t3cloud/mcp`,
    headers: [{ name: "Authorization", value: `Bearer ${threadToken(svc, threadId)}`, sensitive: true }],
  },
});
