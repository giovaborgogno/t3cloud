import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_UPLOAD_BYTES } from "../../body.ts";
import { newToken } from "../../core/usecases.ts";
import type { LinkSession } from "../connections.ts";
import { LinkFailure } from "./failure.ts";

export const UPLOAD_PREFIX = "/api/attachments/upload/";
const BUNDLE_TYPE = "application/x-git-bundle";
const UPLOAD_TTL_MS = 60 * 60_000;
const MAX_PENDING_PER_LINK = 8;
const ABANDONED_AFTER_MS = 10 * 60_000;

interface Upload {
  readonly id: string;
  readonly linkId: string;
  readonly token: string;
  readonly size: number;
  readonly expiresAt: number;
  state: "expected" | "receiving" | "received";
  held: boolean;
  usedAt: number;
}

export class LinkUploads {
  private readonly uploads = new Map<string, Upload>();
  private folder: Promise<string> | null = null;

  private async pathOf(upload: Upload) {
    this.folder ??= mkdtemp(join(tmpdir(), "t3cloud-uploads-"));
    return join(await this.folder, upload.id);
  }

  private async drop(upload: Upload) {
    this.uploads.delete(upload.id);
    await rm(await this.pathOf(upload), { force: true });
  }

  private async expire() {
    for (const upload of [...this.uploads.values()]) if (upload.expiresAt < Date.now()) await this.drop(upload);
  }

  async prepare(link: LinkSession, input: unknown) {
    const upload = (input ?? {}) as { type?: unknown; mimeType?: unknown; sizeBytes?: unknown };
    if (upload.type !== "file" || upload.mimeType !== BUNDLE_TYPE)
      throw new LinkFailure("invalid_request", "t3cloud only takes the Git work of a thread that moves here. A thread without a project can't move here.");
    const size = upload.sizeBytes;
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES)
      throw new LinkFailure("invalid_request", `An upload holds at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MiB.`);
    await this.expire();
    const pending = [...this.uploads.values()].filter((candidate) => candidate.linkId === link.connectionId);
    if (pending.length >= MAX_PENDING_PER_LINK) {
      const abandoned = pending.find((candidate) => !candidate.held && candidate.state !== "receiving" && candidate.usedAt < Date.now() - ABANDONED_AFTER_MS);
      if (!abandoned) throw new LinkFailure("orchestration_error", `This link already has ${MAX_PENDING_PER_LINK} uploads under way. Try again when one of those moves ends.`);
      await this.drop(abandoned);
    }
    const token = newToken("");
    const created: Upload = {
      id: `pending-${crypto.randomUUID()}`, linkId: link.connectionId, token, size, expiresAt: Date.now() + UPLOAD_TTL_MS, state: "expected",
      held: false, usedAt: Date.now(),
    };
    this.uploads.set(created.id, created);
    return { attachmentId: created.id, relativeUrl: `${UPLOAD_PREFIX}${token}`, expiresAt: created.expiresAt };
  }

  async receive(request: Request, token: string) {
    const refuse = (status: number, reason: string) => new Response(reason, { status, headers: { "cache-control": "no-store" } });
    const upload = [...this.uploads.values()].find((candidate) => candidate.token === token);
    if (!upload || upload.expiresAt < Date.now() || upload.state !== "expected") return refuse(404, "This upload has expired or was already used.");
    upload.state = "receiving";
    const wrongSize = `The file is not the ${upload.size} bytes it was announced with.`;
    const path = await this.pathOf(upload);
    const file = Bun.file(path).writer();
    let received = 0;
    try {
      for await (const chunk of request.body ?? []) {
        received += chunk.byteLength;
        if (received > upload.size) break;
        file.write(chunk);
        await file.flush();
      }
      await file.end();
    } catch {
      await Promise.resolve(file.end()).catch(() => undefined);
      await this.drop(upload);
      return refuse(400, "The upload was cut short.");
    }
    if (received !== upload.size) {
      await this.drop(upload);
      return refuse(400, wrongSize);
    }
    if (!this.uploads.has(upload.id)) {
      await rm(path, { force: true });
      return refuse(404, "This upload was discarded.");
    }
    upload.state = "received";
    upload.usedAt = Date.now();
    return new Response(null, { status: 204 });
  }

  find(link: LinkSession, attachmentId: string) {
    if (!attachmentId.startsWith("pending-")) throw new LinkFailure("invalid_request", "The file must be a pending upload from t3_attachment_prepare_upload.");
    const upload = this.uploads.get(attachmentId);
    if (upload && upload.linkId !== link.connectionId) throw new LinkFailure("invalid_request", "Only the caller that prepared a pending upload can import it.");
    if (!upload || upload.state !== "received" || upload.expiresAt < Date.now())
      throw new LinkFailure("invalid_request", "The upload was not found. Upload it again.");
    return upload;
  }

  async hold<Result>(link: LinkSession, attachmentId: string, work: () => Promise<Result>) {
    const upload = this.find(link, attachmentId);
    upload.held = true;
    try {
      return await work();
    } finally {
      upload.held = false;
      upload.usedAt = Date.now();
    }
  }

  async read(link: LinkSession, attachmentId: string) {
    return Bun.file(await this.pathOf(this.find(link, attachmentId))).bytes();
  }

  async discard(link: LinkSession, attachmentId: string) {
    const upload = this.uploads.get(attachmentId);
    if (upload?.linkId === link.connectionId) await this.drop(upload);
  }

  async forget(linkId: string) {
    for (const upload of [...this.uploads.values()]) if (upload.linkId === linkId) await this.drop(upload);
  }

  async stop() {
    this.uploads.clear();
    if (this.folder) await rm(await this.folder, { recursive: true, force: true });
  }
}
