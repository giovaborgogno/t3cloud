import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v2";

function seal(key: Buffer, plain: Buffer, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(key: Buffer, sealed: Buffer, context: string) {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}

export const purpose = {
  sandboxAccount: "sandbox-account",
  credential: (name: string) => `credential:${name}`,
  variable: (environmentId: string, name: string) => `variable:${environmentId}:${name}`,
  threadTitle: (threadId: string) => `thread-title:${threadId}`,
  conversation: (threadId: string, part: "recent" | "complete") => `conversation:${part}:${threadId}`,
  sandboxToken: (sandboxId: string) => `sandbox-token:${sandboxId}`,
  t3Settings: (owner: AccountOwner) => JSON.stringify(["t3-settings", owner.organizationId, owner.userId]),
  mcpGrant: (owner: AccountOwner, key: string) => JSON.stringify(["mcp", owner.organizationId, owner.userId, key]),
  scheduledTask: (owner: AccountOwner, id: string) => JSON.stringify(["scheduled-task", owner.organizationId, owner.userId, id]),
  phoneLink: (owner: AccountOwner) => JSON.stringify(["phone-link", owner.organizationId, owner.userId]),
  phoneNotice: (threadId: string) => `phone-notice:${threadId}`,
  githubAccount: (owner: AccountOwner) => JSON.stringify(["github", owner.organizationId, owner.userId]),
  providerAccount: (owner: AccountOwner, provider: string) => JSON.stringify([owner.organizationId, owner.userId, provider]),
};

interface AccountOwner {
  readonly organizationId: string;
  readonly userId: string;
}

export class MasterKeyMissing extends Error {
  constructor() {
    super(
      "T3CLOUD_MASTER_KEY is missing or shorter than 32 characters. Make one with: openssl rand -base64 32",
    );
  }
}

export class OrganizationCipher {
  constructor(
    private readonly key: Buffer,
    private readonly organizationId: string,
  ) {}

  sealBytes(plain: Buffer, purpose: string) {
    return seal(this.key, plain, `${this.organizationId}:${purpose}`);
  }

  openBytes(sealed: Buffer, purpose: string) {
    return open(this.key, sealed, `${this.organizationId}:${purpose}`);
  }

  seal(plain: string, purpose: string) {
    return `${VERSION}.${this.sealBytes(Buffer.from(plain), purpose).toString("base64")}`;
  }

  open(sealed: string, purpose: string) {
    const [version, body] = sealed.split(".");
    if (version !== VERSION || !body) throw new Error("unreadable sealed value");
    return this.openBytes(Buffer.from(body, "base64"), purpose).toString();
  }
}

export class Vault {
  private readonly master: Buffer;
  readonly masterId: string;

  constructor(masterKey: string | undefined) {
    if (!masterKey || masterKey.length < 32) throw new MasterKeyMissing();
    this.master = createHash("sha256").update(masterKey).digest();
    this.masterId = createHash("sha256").update(this.master).digest("hex").slice(0, 12);
  }

  newOrganizationKey(organizationId: string) {
    const key = randomBytes(32);
    return { key, wrapped: this.wrap(key, organizationId) };
  }

  wrap(key: Buffer, organizationId: string) {
    const body = seal(this.master, key, `organization-key:${organizationId}`).toString("base64");
    return `${VERSION}.${this.masterId}.${body}`;
  }

  unwrap(wrapped: string, organizationId: string) {
    const [version, masterId, body] = wrapped.split(".");
    if (version !== VERSION || !body) throw new Error("unreadable organization key");
    if (masterId !== this.masterId)
      throw new Error("an organization key was wrapped with a different T3CLOUD_MASTER_KEY");
    return open(this.master, Buffer.from(body, "base64"), `organization-key:${organizationId}`);
  }

  cipher(key: Buffer, organizationId: string) {
    return new OrganizationCipher(key, organizationId);
  }
}
