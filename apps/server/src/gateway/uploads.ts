import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newToken } from "../core/usecases.ts";

export const UPLOAD_PREFIX = "/api/attachments/upload/";

const refuse = (status: number, reason: string) => new Response(reason, { status, headers: { "cache-control": "no-store" } });

export interface Upload<Details> {
  readonly id: string;
  readonly owner: string;
  readonly token: string;
  readonly size: number;
  readonly details: Details;
  expiresAt: number;
  state: "expected" | "receiving" | "received";
  held: boolean;
  usedAt: number;
}

export class Uploads<Details> {
  private readonly uploads = new Map<string, Upload<Details>>();
  private folder: Promise<string> | null = null;

  constructor(private readonly keptForMs?: number) {}

  protected async pathOf(upload: Upload<Details>) {
    this.folder ??= mkdtemp(join(tmpdir(), "t3cloud-uploads-"));
    return join(await this.folder, upload.id);
  }

  protected async drop(upload: Upload<Details>) {
    this.uploads.delete(upload.id);
    await rm(await this.pathOf(upload), { force: true });
  }

  protected async expire() {
    for (const upload of [...this.uploads.values()]) if (upload.expiresAt < Date.now() && !upload.held) await this.drop(upload);
  }

  protected of(owner: string) {
    return [...this.uploads.values()].filter((upload) => upload.owner === owner);
  }

  protected add(owner: string, size: number, ttlMs: number, details: Details, suffix = "") {
    const upload: Upload<Details> = {
      id: `pending-${crypto.randomUUID()}${suffix}`, owner, token: newToken(""), size, details, expiresAt: Date.now() + ttlMs, state: "expected",
      held: false, usedAt: Date.now(),
    };
    this.uploads.set(upload.id, upload);
    return upload;
  }

  protected get(owner: string, id: string) {
    const upload = this.uploads.get(id);
    return upload?.owner === owner ? upload : null;
  }

  protected belongsToAnother(owner: string, id: string) {
    const upload = this.uploads.get(id);
    return upload !== undefined && upload.owner !== owner;
  }

  protected received(owner: string, id: string) {
    const upload = this.get(owner, id);
    return upload?.state === "received" && upload.expiresAt >= Date.now() ? upload : null;
  }

  protected async holding<Result>(upload: Upload<Details>, work: () => Promise<Result>) {
    upload.held = true;
    try {
      return await work();
    } finally {
      upload.held = false;
      upload.usedAt = Date.now();
    }
  }

  protected find(matches: (upload: Upload<Details>) => boolean) {
    return [...this.uploads.values()].find(matches);
  }

  private byToken(token: string) {
    return this.find((upload) => upload.token === token);
  }

  expects(token: string) {
    return this.byToken(token) !== undefined;
  }

  async receive(request: Request, token: string) {
    const upload = this.byToken(token);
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
    if (this.keptForMs) upload.expiresAt = Date.now() + this.keptForMs;
    return new Response(null, { status: 204 });
  }

  async forget(owner: string) {
    for (const upload of this.of(owner)) await this.drop(upload);
  }

  async stop() {
    this.uploads.clear();
    if (this.folder) await rm(await this.folder, { recursive: true, force: true });
  }
}
