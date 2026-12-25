import { extname } from "node:path";
import * as Effect from "effect/Effect";
import type { AttachmentCreateUploadUrlInput } from "@t3tools/contracts/assets";
import { MAX_UPLOAD_BYTES } from "../body.ts";
import type { Fleet } from "../core/fleet.ts";
import { newToken } from "../core/usecases.ts";
import { endpointUrl } from "../sandbox/endpoint.ts";
import { askSandbox } from "../sandbox/upstream.ts";
import { ASSET_SAFETY, heldAssetToken, heldAssetUrl, isPendingAttachment } from "./assets.ts";
import type { GatewaySession } from "./rpc.ts";
import { UPLOAD_PREFIX, Uploads, type Upload } from "./uploads.ts";

export type AnnouncedFile = AttachmentCreateUploadUrlInput;

interface Details {
  readonly file: AnnouncedFile;
  readonly viewToken: string;
  readonly inThread: Map<string, string>;
}

const MIB = 1024 * 1024;
const UPLOAD_TTL_MS = 10 * 60_000;
const KEPT_FOR_MS = 24 * 60 * 60_000;
const DELIVERY_TIMEOUT_MS = 5 * 60_000;
const MAX_FILES_PER_PERSON = 200;
const MAX_BYTES_PER_PERSON = 512 * MIB;
const DELIVERIES_AT_ONCE = 4;

const personOf = ({ organizationId, userId }: GatewaySession) => `${organizationId}/${userId}`;

function idSuffix({ type, name }: AnnouncedFile) {
  if (type !== "file") return "";
  const extension = extname(name).slice(1).toLowerCase();
  return `-${/^[a-z0-9]{1,10}$/.test(extension) && extension !== "part" ? extension : "bin"}`;
}

function pendingIn(value: unknown, found = new Set<string>()) {
  if (Array.isArray(value)) for (const item of value) pendingIn(item, found);
  else if (value && typeof value === "object") {
    const { type, id } = value as { type?: unknown; id?: unknown };
    if ((type === "image" || type === "file") && typeof id === "string" && isPendingAttachment(id)) found.add(id);
    else for (const item of Object.values(value)) pendingIn(item, found);
  }
  return found;
}

const attachedTo = (payload: Record<string, unknown>) =>
  [...pendingIn([payload.attachments, (payload.initialMessage as { attachments?: unknown } | undefined)?.attachments, payload.attachmentsByQuestionId])];

function renamed(value: unknown, names: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return names.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => renamed(item, names));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renamed(item, names)]));
}

export class Attachments extends Uploads<Details> {
  constructor(private readonly fleet: Fleet) {
    super(KEPT_FOR_MS);
  }

  async prepare(session: GatewaySession, file: AnnouncedFile) {
    if (file.sizeBytes > MAX_UPLOAD_BYTES) throw new Error(`an attachment holds at most ${MAX_UPLOAD_BYTES / MIB} MiB.`);
    const person = personOf(session);
    await this.expire();
    await this.makeRoom(person, file.sizeBytes);
    const upload = this.add(person, file.sizeBytes, UPLOAD_TTL_MS, { file, viewToken: newToken(""), inThread: new Map() }, idSuffix(file));
    return { attachmentId: upload.id, relativeUrl: `${UPLOAD_PREFIX}${upload.token}`, expiresAt: upload.expiresAt };
  }

  private async makeRoom(person: string, size: number) {
    const full = () => {
      const kept = this.of(person);
      return kept.length >= MAX_FILES_PER_PERSON || kept.reduce((total, upload) => total + upload.size, size) > MAX_BYTES_PER_PERSON;
    };
    const sent = this.of(person).filter((upload) => upload.details.inThread.size && !upload.held).sort((a, b) => a.usedAt - b.usedAt);
    while (full()) {
      const oldest = sent.shift();
      if (!oldest) throw new Error(`you have too many attachments waiting to be sent: at most ${MAX_FILES_PER_PERSON} files and ${MAX_BYTES_PER_PERSON / MIB} MiB. Send or remove some first.`);
      await this.drop(oldest);
    }
  }

  async discard(session: GatewaySession, id: string) {
    const upload = this.get(personOf(session), id);
    if (upload && !upload.held) await this.drop(upload);
    return null;
  }

  assetUrl(session: GatewaySession, id: string) {
    const upload = this.received(personOf(session), id);
    return upload && { relativeUrl: heldAssetUrl(upload.details.viewToken, upload.details.file.name), expiresAt: upload.expiresAt };
  }

  async serve(path: string) {
    const token = heldAssetToken(path);
    const upload = token ? this.find((candidate) => candidate.details.viewToken === token) : undefined;
    if (!upload || upload.state !== "received" || upload.expiresAt < Date.now()) return null;
    const { type, mimeType } = upload.details.file;
    return new Response(Bun.file(await this.pathOf(upload)), {
      headers: {
        ...ASSET_SAFETY, "cache-control": "private, no-store",
        ...(type === "file" ? { "content-type": "application/octet-stream", "content-disposition": "attachment" } : { "content-type": mimeType }),
      },
    });
  }

  requireAll(session: GatewaySession, payload: Record<string, unknown>) {
    if (attachedTo(payload).some((id) => !this.received(personOf(session), id)))
      throw new Error("an attachment is no longer on the server. Remove it and attach it again.");
  }

  async deliver(session: GatewaySession, threadId: string, payload: Record<string, unknown>) {
    const uploads = attachedTo(payload).flatMap((id) => this.received(personOf(session), id) ?? []);
    if (!uploads.length) return payload;
    const names = new Map<string, string>();
    await Effect.runPromise(Effect.forEach(
      uploads,
      (upload) => Effect.tryPromise({
        try: async () => names.set(upload.id, upload.details.inThread.get(threadId) ?? (await this.holding(upload, () => this.send(upload, threadId)))),
        catch: (error) => error,
      }),
      { concurrency: DELIVERIES_AT_ONCE, discard: true },
    ));
    return renamed(payload, names) as Record<string, unknown>;
  }

  private async send(upload: Upload<Details>, threadId: string) {
    const { file, inThread } = upload.details;
    const client = await this.fleet.clientFor(threadId);
    const { endpoint } = await this.fleet.endpointFor(threadId);
    const slot = (await Effect.runPromise(client["attachments.createUploadUrl"]!(file) as Effect.Effect<unknown, unknown>)) as { attachmentId: string; relativeUrl: string };
    const response = await askSandbox(endpointUrl(endpoint, slot.relativeUrl), {
      method: "POST",
      headers: { ...endpoint.headers, "content-type": file.mimeType },
      body: Bun.file(await this.pathOf(upload)),
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`the sandbox did not take '${file.name}' (HTTP ${response.status}). Send it again.`);
    inThread.set(threadId, slot.attachmentId);
    return slot.attachmentId;
  }
}
