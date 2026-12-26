import { gunzip, gzip } from "node:zlib";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as schema from "@t3cloud/db/schema";
import { readCapped } from "../body.ts";
import { endpointUrl } from "../sandbox/endpoint.ts";
import type { SandboxEndpoint } from "../sandbox/provider.ts";
import { askSandbox, type T3Client } from "../sandbox/upstream.ts";
import { purpose } from "../vault/vault.ts";
import type { Services } from "./services.ts";
import { toJson } from "./t3codec.ts";

const RECENT_WITHIN = "20 seconds";
const COMPLETE_WITHIN_MS = 60_000;
const MAX_COMPLETE_BYTES = 64 * 1024 * 1024;

const compress = promisify(gzip);
const expand = promisify(gunzip);

export interface ThreadSnapshot {
  readonly snapshotSequence: number;
  readonly projection: Record<string, unknown> & {
    readonly thread: { readonly title: string };
    readonly visibleTurnItems: readonly unknown[];
    readonly updatedAt: string;
  };
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly latestLocalTurnOrdinal: number | null;
}

export interface SavedConversation {
  readonly upToDate: boolean;
  readonly eventLogId: string | null;
  readonly snapshot: ThreadSnapshot;
}

interface LiveThread {
  readonly threadId: string;
  readonly thread: { readonly organizationId: string };
  readonly upstream: { readonly client: T3Client };
  readonly endpoint: SandboxEndpoint;
  readonly token: string;
}

type Part = "recent" | "complete";
type StreamItem = { kind: string; eventLogId?: string } & Partial<ThreadSnapshot>;

export class Conversations {
  private readonly incomplete = new Set<string>();

  constructor(private readonly svc: Services) {}

  save(live: LiveThread) {
    return this.store(live).then(
      () => true,
      (error) => {
        console.error("[t3cloud] could not save a thread's conversation", error);
        return false;
      },
    );
  }

  async read(threadId: string, part: Part): Promise<SavedConversation | null> {
    const saved = schema.conversation;
    const [row] = await this.svc.db
      .select({ organizationId: saved.organizationId, eventLogId: saved.eventLogId, sequence: saved.sequence, body: saved[part] })
      .from(saved)
      .where(eq(saved.threadId, threadId));
    if (!row?.body) return null;
    const cipher = await this.svc.keys.cipher(row.organizationId);
    const snapshot = JSON.parse((await expand(cipher.openBytes(row.body, purpose.conversation(threadId, part)))).toString()) as ThreadSnapshot;
    return { eventLogId: row.eventLogId, snapshot, upToDate: snapshot.snapshotSequence >= row.sequence };
  }

  async sequenceOf(threadId: string) {
    const { sequence, threadId: id } = schema.conversation;
    const [row] = await this.svc.db.select({ sequence }).from(schema.conversation).where(eq(id, threadId));
    return row?.sequence ?? null;
  }

  private async store(live: LiveThread) {
    const { threadId, thread: { organizationId } } = live;
    const { eventLogId, snapshot } = await this.recentOf(live);
    const [known] = await this.svc.db
      .select({ sequence: schema.conversation.sequence, eventLogId: schema.conversation.eventLogId })
      .from(schema.conversation)
      .where(eq(schema.conversation.threadId, threadId));
    const sameLog = known?.eventLogId === eventLogId;
    if (known && known.sequence === snapshot.snapshotSequence && sameLog && !this.incomplete.has(threadId)) return;
    let failure: { readonly error: unknown } | null = null;
    const complete = snapshot.hasMoreHistory
      ? await this.completeOf(live).catch((error: unknown) => {
          failure = { error };
          return null;
        })
      : snapshot;
    const cipher = await this.svc.keys.cipher(organizationId);
    const seal = async (value: ThreadSnapshot, part: Part) =>
      cipher.sealBytes(await compress(JSON.stringify(value)), purpose.conversation(threadId, part));
    const values = {
      sequence: snapshot.snapshotSequence,
      eventLogId,
      recent: await seal(snapshot, "recent"),
      ...((!failure || !sameLog) && { complete: complete && (await seal(complete, "complete")) }),
      savedAt: new Date(),
    };
    await this.svc.db
      .insert(schema.conversation)
      .values({ threadId, organizationId, ...values })
      .onConflictDoUpdate({ target: schema.conversation.threadId, set: values });
    if (!failure) return void this.incomplete.delete(threadId);
    this.incomplete.add(threadId);
    throw (failure as { error: unknown }).error;
  }

  private async recentOf({ threadId, upstream }: LiveThread) {
    const method = "orchestration.subscribeThread";
    const stream = upstream.client[method]!({ threadId, requestCompletionMarker: true, acceptBoundedSnapshot: true }) as Stream.Stream<unknown, unknown>;
    let snapshot: ThreadSnapshot | null = null;
    let eventLogId: string | null = null;
    await Effect.runPromise(
      stream.pipe(
        Stream.map((item) => toJson(method, item) as StreamItem),
        Stream.takeUntil(({ kind }) => kind === "synchronized"),
        Stream.runForEach((item) =>
          Effect.sync(() => {
            if (item.kind === "synchronized") eventLogId = item.eventLogId ?? null;
            if (item.kind === "snapshot") snapshot = windowOf(item as ThreadSnapshot);
          }),
        ),
        Effect.timeout(RECENT_WITHIN),
      ),
    );
    if (!snapshot) throw new Error("T3 Code sent no snapshot of the thread");
    return { eventLogId, snapshot: snapshot as ThreadSnapshot };
  }

  private async completeOf({ threadId, endpoint, token }: LiveThread) {
    const response = await askSandbox(endpointUrl(endpoint, `/api/orchestration/threads/${encodeURIComponent(threadId)}`), {
      headers: { ...endpoint.headers, authorization: `Bearer ${token}`, "x-t3-orchestration-protocol": "2", accept: "application/json" },
      signal: AbortSignal.timeout(COMPLETE_WITHIN_MS),
    });
    if (!response.ok) throw new Error(`T3 Code answered HTTP ${response.status} for a thread's conversation`);
    const body = await readCapped(response, MAX_COMPLETE_BYTES);
    if (body === null) return null;
    return windowOf(JSON.parse(new TextDecoder().decode(body)) as ThreadSnapshot);
  }
}

const windowOf = ({ snapshotSequence, projection, historyCursor, hasMoreHistory, latestLocalTurnOrdinal }: Partial<ThreadSnapshot>): ThreadSnapshot => ({
  snapshotSequence: snapshotSequence!,
  projection: projection!,
  historyCursor: historyCursor ?? null,
  hasMoreHistory: hasMoreHistory ?? false,
  latestLocalTurnOrdinal: latestLocalTurnOrdinal ?? null,
});
