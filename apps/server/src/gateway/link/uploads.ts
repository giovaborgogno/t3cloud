import { MAX_UPLOAD_BYTES } from "../../body.ts";
import type { LinkSession } from "../connections.ts";
import { UPLOAD_PREFIX, Uploads } from "../uploads.ts";
import { LinkFailure } from "./failure.ts";

const BUNDLE_TYPE = "application/x-git-bundle";
const UPLOAD_TTL_MS = 60 * 60_000;
const MAX_PENDING_PER_LINK = 8;
const ABANDONED_AFTER_MS = 10 * 60_000;

export class LinkUploads extends Uploads<null> {
  async prepare(link: LinkSession, input: unknown) {
    const upload = (input ?? {}) as { type?: unknown; mimeType?: unknown; sizeBytes?: unknown };
    if (upload.type !== "file" || upload.mimeType !== BUNDLE_TYPE)
      throw new LinkFailure("invalid_request", "t3cloud only takes the Git work of a thread that moves here. A thread without a project can't move here.");
    const size = upload.sizeBytes;
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES)
      throw new LinkFailure("invalid_request", `An upload holds at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MiB.`);
    await this.expire();
    const underWay = this.of(link.connectionId);
    if (underWay.length >= MAX_PENDING_PER_LINK) {
      const abandoned = underWay.find((candidate) => !candidate.held && candidate.state !== "receiving" && candidate.usedAt < Date.now() - ABANDONED_AFTER_MS);
      if (!abandoned) throw new LinkFailure("orchestration_error", `This link already has ${MAX_PENDING_PER_LINK} uploads underWay way. Try again when one of those moves ends.`);
      await this.drop(abandoned);
    }
    const created = this.add(link.connectionId, size, UPLOAD_TTL_MS, null);
    return { attachmentId: created.id, relativeUrl: `${UPLOAD_PREFIX}${created.token}`, expiresAt: created.expiresAt };
  }

  private pending(link: LinkSession, attachmentId: string) {
    if (!attachmentId.startsWith("pending-")) throw new LinkFailure("invalid_request", "The file must be a pending upload from t3_attachment_prepare_upload.");
    if (this.belongsToAnother(link.connectionId, attachmentId)) throw new LinkFailure("invalid_request", "Only the caller that prepared a pending upload can import it.");
    const upload = this.received(link.connectionId, attachmentId);
    if (!upload) throw new LinkFailure("invalid_request", "The upload was not found. Upload it again.");
    return upload;
  }

  async hold<Result>(link: LinkSession, attachmentId: string, work: () => Promise<Result>) {
    return this.holding(this.pending(link, attachmentId), work);
  }

  async read(link: LinkSession, attachmentId: string) {
    return Bun.file(await this.pathOf(this.pending(link, attachmentId))).bytes();
  }

  async discard(link: LinkSession, attachmentId: string) {
    const upload = this.get(link.connectionId, attachmentId);
    if (upload) await this.drop(upload);
  }
}
