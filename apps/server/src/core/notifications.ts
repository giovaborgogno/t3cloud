import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { T3CloudError } from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import { isMember } from "../auth/actor.ts";
import { purpose } from "../vault/vault.ts";
import type { Fleet, ThreadShellUpdate } from "./fleet.ts";
import { ownerKey, type Owner, type Services } from "./services.ts";
import { newHostKey, T3Connect, T3ConnectRefused, verificationCode, type EnvironmentLink, type HostKey } from "./t3-connect.ts";
import { isFinal, noticeOf, type ThreadNotice } from "./thread-notice.ts";

const links = schema.phoneLink;
const notices = schema.phoneNotice;
type LinkRow = typeof links.$inferSelect;
type NoticeRow = typeof notices.$inferSelect;
type Secret = HostKey & { readonly link: EnvironmentLink | null };

interface Latest {
  readonly owner: Owner | null;
  notice: ThreadNotice | null;
  readonly gone: boolean;
}

const FAST_CHECKS_MS = 30 * 60_000;
const SLOW_CHECK_MS = 60_000;
const BUSY_MS = 250;
const MAX_ATTEMPTS = 60;
const CLEARED = "cleared:";

const ASK_AGAIN = "Turn phone notifications on again to retry.";
const ENDED: Record<string, string> = {
  rejected: `T3 Code rejected the connection request. ${ASK_AGAIN}`,
  cancelled: `The connection request was cancelled. ${ASK_AGAIN}`,
  expired: `The connection request expired. ${ASK_AGAIN}`,
  linked: `The request was approved, but t3cloud could not finish connecting. ${ASK_AGAIN}`,
};
const REMOVED = "T3 Connect no longer accepts notifications from this server. Turn phone notifications on again to reconnect.";
const OTHER_KEY = "This T3 account already has a connection to this server. Remove the old connection in T3 Connect, then turn phone notifications on again.";

const HEADLINES: Record<ThreadNotice["phase"], Pick<RelayAgentActivityState, "headline" | "detail">> = {
  waiting_for_approval: { headline: "Approval needed" },
  waiting_for_input: { headline: "Your answer is needed" },
  completed: { headline: "Agent finished", detail: "Open the thread to review the result." },
  failed: { headline: "Run failed", detail: "Open the thread to see what went wrong." },
};

const isOwner = ({ organizationId, userId }: Owner) => and(eq(links.organizationId, organizationId), eq(links.userId, userId));
const ofOwner = ({ organizationId, userId }: Owner) => and(eq(notices.organizationId, organizationId), eq(notices.userId, userId));

function masked(address: string) {
  const at = address.lastIndexOf("@");
  return at > 0 ? `${address[0]}***${address.slice(at)}` : "***";
}

function toPersonError(error: unknown) {
  if (error instanceof T3ConnectRefused) {
    if (error.reason === "invalid_address") return new T3CloudError("invalid_input", "T3 Connect rejected this address. Check the email you use for your T3 account.");
    if (error.httpStatus === 429) return new T3CloudError("provider_error", "T3 Connect is limiting requests. Try again later.");
    return new T3CloudError("provider_error", "T3 Connect declined the request.");
  }
  return new T3CloudError("provider_error", error instanceof Error ? error.message : "Could not reach T3 Connect. Try again later.");
}

export class PhoneNotifications {
  readonly timing = { cooldown: 10_000, hold: 5_000, check: 10_000, retries: [1_000, 2_000, 4_000, 8_000, 16_000], steadyRetry: 60_000 };
  readonly connect: T3Connect;
  private readonly on = new Set<string>();
  private readonly latest = new Map<string, Latest>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly busy = new Set<string>();
  private readonly attempts = new Map<string, number>();
  private readonly checked = new Map<string, number>();
  private readonly lastAction = new Map<string, number>();
  private readonly running = new Set<Promise<void>>();
  private checking: ReturnType<typeof setTimeout> | null = null;
  private pausedUntil = 0;
  private stopping = false;

  constructor(
    private readonly svc: Services,
    fleet: Pick<Fleet, "onThreadShell" | "onThreadGone">,
  ) {
    this.connect = new T3Connect(svc.config);
    fleet.onThreadShell((update) => this.hear(update));
    fleet.onThreadGone((threadId) => {
      if (this.on.size) this.queue(threadId, { owner: null, notice: null, gone: true }, 0);
    });
  }

  async load() {
    for (const row of await this.svc.db.select().from(links).where(eq(links.status, "on"))) this.on.add(ownerKey(row));
  }

  async start() {
    const unsent = await this.svc.db.select({ threadId: notices.threadId }).from(notices).where(isNotNull(notices.unsent));
    for (const { threadId } of unsent) if (!this.timers.has(threadId)) this.schedule(threadId, 0);
    this.checkLater();
  }

  async stop() {
    this.stopping = true;
    if (this.checking) clearTimeout(this.checking);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.connect.close();
    await this.settled();
  }

  async settled() {
    while (this.running.size) await Promise.all(this.running);
  }

  private track(work: Promise<unknown>, what: string) {
    const tracked: Promise<void> = work
      .then(() => undefined, (error) => {
        if (!this.stopping) console.error(`[t3cloud] ${what}`, error);
      })
      .finally(() => this.running.delete(tracked));
    this.running.add(tracked);
    return tracked;
  }

  private async read(owner: Owner) {
    const [row] = await this.svc.db.select().from(links).where(isOwner(owner));
    return row ?? null;
  }

  private async open(row: LinkRow) {
    const cipher = await this.svc.keys.cipher(row.organizationId);
    return JSON.parse(cipher.open(row.secret, purpose.phoneLink(row))) as Secret;
  }

  private async seal(owner: Owner, secret: Secret) {
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    return cipher.seal(JSON.stringify(secret), purpose.phoneLink(owner));
  }

  private hurried(owner: Owner) {
    const key = ownerKey(owner);
    const now = Date.now();
    if (now - (this.lastAction.get(key) ?? 0) < this.timing.cooldown)
      throw new T3CloudError("conflict", "Wait ten seconds and try again.");
    this.lastAction.set(key, now);
  }

  async get(owner: Owner) {
    const row = await this.read(owner);
    const asking = row?.status === "asking" && row.requestId ? row : null;
    return {
      status: row?.status ?? ("off" as const),
      sentTo: row && row.status !== "off" ? row.sentTo : null,
      code: asking ? verificationCode(asking.requestId!, (await this.open(asking)).publicKey) : null,
      expiresAt: asking?.expiresAt?.toISOString() ?? null,
      problem: row?.problem ?? null,
    };
  }

  async turnOn(owner: Owner, email: string) {
    this.hurried(owner);
    const before = await this.read(owner);
    if (before?.status === "on") throw new T3CloudError("conflict", "Phone notifications are already on.");
    const { privateKey, publicKey } = before ? await this.open(before) : newHostKey();
    const key = { privateKey, publicKey };
    const request = await this.connect.ask(key, email).catch((error) => {
      throw toPersonError(error);
    });
    const values = {
      secret: await this.seal(owner, { ...key, link: null }),
      status: "asking" as const,
      requestId: request.requestId,
      sentTo: masked(email),
      expiresAt: new Date(request.expiresAt),
      askedAt: new Date(),
      linkedAt: null,
      problem: null,
    };
    await this.svc.db.insert(links).values({ organizationId: owner.organizationId, userId: owner.userId, ...values })
      .onConflictDoUpdate({ target: [links.organizationId, links.userId], set: values });
    this.checked.delete(ownerKey(owner));
    if (before?.status === "asking" && before.requestId && before.requestId !== request.requestId)
      await this.connect.cancel(key, before.requestId).catch(() => undefined);
    return this.get(owner);
  }

  async turnOff(owner: Owner) {
    const row = await this.read(owner);
    if (row) {
      await this.forget(row, "off", null);
      if (row.status === "asking" && row.requestId) await this.connect.cancel(await this.open(row), row.requestId).catch(() => undefined);
    }
    return { ok: true as const };
  }

  private async forget(row: LinkRow, status: "off" | "failed", problem: string | null) {
    this.on.delete(ownerKey(row));
    const secret = await this.seal(row, { ...(await this.open(row)), link: null });
    await this.svc.db.transaction(async (tx) => {
      await tx.update(links).set({ secret, status, problem, requestId: null, expiresAt: null, linkedAt: null }).where(isOwner(row));
      await tx.delete(notices).where(ofOwner(row));
    });
    for (const [threadId, { owner }] of this.latest)
      if (owner && ownerKey(owner) === ownerKey(row)) this.drop(threadId);
  }

  async test(owner: Owner) {
    const row = await this.read(owner);
    if (row?.status !== "on") throw new T3CloudError("precondition_failed", "Turn on phone notifications before sending a test.");
    this.hurried(owner);
    const secret = await this.open(row);
    const threadId = `t3cloud-test-${randomUUID()}`;
    const state = this.state(threadId, "t3cloud", {
      key: threadId, phase: "completed", title: "Test notification", model: "t3cloud", since: "", updatedAt: new Date().toISOString(),
    }, "/");
    const { deliveries } = await this.connect.publish(secret, secret.link!, threadId, state, randomUUID()).catch(async (error) => {
      if (await this.lost(row, error)) throw new T3CloudError("precondition_failed", REMOVED);
      throw toPersonError(error);
    });
    return { phones: deliveries.length };
  }

  private checkLater() {
    if (this.stopping) return;
    this.checking = setTimeout(() => {
      void this.track(this.checkRequests(), "phone notification requests").then(() => this.checkLater());
    }, this.timing.check);
  }

  async checkRequests() {
    const now = Date.now();
    for (const row of await this.svc.db.select().from(links).where(eq(links.status, "asking"))) {
      const key = ownerKey(row);
      const fresh = now - (row.askedAt?.getTime() ?? 0) < FAST_CHECKS_MS;
      if (!fresh && now - (this.checked.get(key) ?? 0) < SLOW_CHECK_MS) continue;
      this.checked.set(key, now);
      await this.check(row).catch((error) => console.error("[t3cloud] could not check a phone notification request", error));
    }
  }

  private async check(row: LinkRow) {
    const requestId = row.requestId!;
    const isRequest = and(isOwner(row), eq(links.status, "asking"), eq(links.requestId, requestId));
    const end = (problem: string) =>
      this.svc.db.update(links).set({ status: "failed", problem, requestId: null, expiresAt: null }).where(isRequest);
    if (!(await isMember(this.svc.db, row.organizationId, row.userId))) return void (await end(ENDED.cancelled!));
    const secret = await this.open(row);
    try {
      const request = await this.connect.poll(secret, requestId);
      if (request.challenge === null) {
        if (ENDED[request.status]) await end(ENDED[request.status]!);
        return;
      }
      const link = await this.connect.link(secret, requestId, request.challenge);
      const saved = await this.svc.db.update(links)
        .set({ secret: await this.seal(row, { ...secret, link }), status: "on", problem: null, requestId: null, expiresAt: null, linkedAt: new Date() })
        .where(isRequest).returning({ userId: links.userId });
      if (saved.length) this.on.add(ownerKey(row));
    } catch (error) {
      if (!(error instanceof T3ConnectRefused)) return;
      if (error.reason === "environment_key_mismatch") await end(OTHER_KEY);
      else if (error.code === "host_request_not_found" || error.reason === "key_mismatch") await end(ENDED.expired!);
      else if (error.requestStatus && ENDED[error.requestStatus]) await end(ENDED[error.requestStatus]!);
    }
  }

  private hear({ organizationId, userId, threadId, shell }: ThreadShellUpdate) {
    const owner = { organizationId, userId };
    if (!this.on.has(ownerKey(owner))) return;
    const notice = noticeOf(shell);
    const before = this.latest.get(threadId);
    if (before && !before.gone && before.notice?.key === notice?.key) {
      before.notice = notice;
      return;
    }
    this.queue(threadId, { owner, notice, gone: false }, isFinal(notice) ? this.timing.hold : 0);
  }

  private queue(threadId: string, latest: Latest, afterMs: number) {
    this.latest.set(threadId, latest);
    this.attempts.delete(threadId);
    this.schedule(threadId, afterMs);
  }

  private schedule(threadId: string, afterMs: number) {
    if (this.stopping) return;
    clearTimeout(this.timers.get(threadId));
    this.timers.set(threadId, setTimeout(() => {
      this.timers.delete(threadId);
      const paused = this.pausedUntil - Date.now();
      if (paused > 0) return this.schedule(threadId, paused);
      if (this.busy.has(threadId)) return this.schedule(threadId, BUSY_MS);
      this.busy.add(threadId);
      void this.track(this.settle(threadId).finally(() => this.busy.delete(threadId)), "phone notification");
    }, afterMs));
  }

  private drop(threadId: string) {
    this.latest.delete(threadId);
    this.attempts.delete(threadId);
    clearTimeout(this.timers.get(threadId));
    this.timers.delete(threadId);
  }

  private async settle(threadId: string) {
    const latest = this.latest.get(threadId);
    const [row] = await this.svc.db.select().from(notices).where(eq(notices.threadId, threadId));
    const owner = row ?? latest?.owner;
    if (!owner) return this.drop(threadId);
    const linkRow = await this.read(owner);
    if (linkRow?.status !== "on") return this.drop(threadId);
    if (!(await isMember(this.svc.db, owner.organizationId, owner.userId))) return this.forget(linkRow, "off", null);
    const next = latest ? await this.advance(threadId, owner, linkRow, row, latest) : row;
    if (next?.unsent) await this.send(next, linkRow);
    if (latest?.gone && !(await this.isUnsent(threadId))) {
      await this.svc.db.delete(notices).where(eq(notices.threadId, threadId));
      this.drop(threadId);
    }
  }

  private async isUnsent(threadId: string) {
    const [row] = await this.svc.db.select({ unsent: notices.unsent }).from(notices).where(eq(notices.threadId, threadId));
    return Boolean(row?.unsent);
  }

  private async advance(threadId: string, owner: Owner, link: LinkRow, row: NoticeRow | undefined, { notice }: Latest) {
    if (!notice && (!row || row.key.startsWith(CLEARED))) return row;
    const thread = notice && (await this.threadOf(threadId));
    if (notice && !row && new Date(notice.since) < new Date(Math.max(link.linkedAt!.getTime(), thread?.createdAt.getTime() ?? 0))) return undefined;
    const key = notice?.key ?? `${CLEARED}${row!.key}`;
    if (row?.key === key) return row;
    const state = notice && this.state(threadId, thread?.environment.trim() || "t3cloud", notice);
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    const unsent = cipher.seal(JSON.stringify(state), purpose.phoneNotice(threadId));
    const [saved] = await this.svc.db.insert(notices)
      .values({ threadId, organizationId: owner.organizationId, userId: owner.userId, key, unsent })
      .onConflictDoUpdate({ target: notices.threadId, set: { key, unsent } })
      .returning();
    return saved;
  }

  private async threadOf(threadId: string) {
    const [row] = await this.svc.db.select({ environment: schema.environment.name, createdAt: schema.thread.createdAt }).from(schema.thread)
      .innerJoin(schema.environment, eq(schema.environment.id, schema.thread.environmentId))
      .where(eq(schema.thread.id, threadId));
    return row;
  }

  private state(threadId: string, projectTitle: string, notice: ThreadNotice, deepLink?: string) {
    const { environmentId } = this.connect;
    return {
      environmentId,
      threadId,
      projectTitle,
      threadTitle: notice.title,
      phase: notice.phase,
      ...HEADLINES[notice.phase],
      modelTitle: notice.model,
      updatedAt: notice.updatedAt,
      deepLink: deepLink ?? `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`,
    } as RelayAgentActivityState;
  }

  private async send(row: NoticeRow, linkRow: LinkRow) {
    const cipher = await this.svc.keys.cipher(row.organizationId);
    const state = JSON.parse(cipher.open(row.unsent!, purpose.phoneNotice(row.threadId))) as RelayAgentActivityState | null;
    const secret = await this.open(linkRow);
    const once = createHash("sha256").update(JSON.stringify([row.threadId, row.key, linkRow.linkedAt])).digest("base64url");
    const done = () => this.svc.db.update(notices).set({ unsent: null }).where(and(eq(notices.threadId, row.threadId), eq(notices.key, row.key)));
    try {
      await this.connect.publish(secret, secret.link!, row.threadId, state, once);
      await done();
    } catch (error) {
      if (error instanceof T3ConnectRefused && error.reason === "replayed_nonce") return void (await done());
      if (await this.lost(linkRow, error)) return;
      if (error instanceof T3ConnectRefused && error.reason === "invalid_signature_or_payload") {
        console.error("[t3cloud] T3 Connect refused a phone notification", error.message);
        return void (await done());
      }
      if (error instanceof T3ConnectRefused && error.httpStatus === 429)
        this.pausedUntil = Date.now() + (error.retryAfterSeconds ?? 60) * 1000;
      await this.retry(row.threadId, done);
    }
  }

  private async retry(threadId: string, giveUp: () => PromiseLike<unknown>) {
    const attempts = (this.attempts.get(threadId) ?? 0) + 1;
    if (attempts > MAX_ATTEMPTS) {
      this.attempts.delete(threadId);
      await giveUp();
      return;
    }
    this.attempts.set(threadId, attempts);
    if (!this.timers.has(threadId)) this.schedule(threadId, this.timing.retries[attempts - 1] ?? this.timing.steadyRetry);
  }

  private async lost(row: LinkRow, error: unknown) {
    if (!(error instanceof T3ConnectRefused) || error.httpStatus !== 401 || error.reason !== "not_authorized") return false;
    const current = await this.read(row);
    if (current?.status === "on" && current.linkedAt?.getTime() === row.linkedAt?.getTime()) await this.forget(current, "failed", REMOVED);
    return true;
  }
}
