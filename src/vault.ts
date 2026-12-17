import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v1";

function aes(key: Buffer, plain: Buffer, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function unaes(key: Buffer, sealed: Buffer, context: string) {
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}

export class Vault {
  private readonly key: Buffer;
  readonly keyId: string;

  constructor(masterKey: string) {
    if (masterKey.length < 32)
      throw new Error(
        "BERTH_MASTER_KEY must be at least 32 characters; make one with: bun run berth keygen",
      );
    this.key = createHash("sha256").update(masterKey).digest();
    this.keyId = createHash("sha256").update(this.key).digest("hex").slice(0, 12);
  }

  static generate() {
    return randomBytes(32).toString("base64");
  }

  seal(plain: string | Buffer, context: string) {
    const dataKey = randomBytes(32);
    const wrapped = aes(this.key, dataKey, `key:${context}`);
    const body = aes(dataKey, Buffer.from(plain), context);
    return [VERSION, this.keyId, wrapped.toString("base64"), body.toString("base64")].join(".");
  }

  openBuffer(sealed: string, context: string) {
    const [version, keyId, wrapped, body] = sealed.split(".");
    if (version !== VERSION || !wrapped || !body) throw new Error("unreadable sealed value");
    if (keyId !== this.keyId)
      throw new Error("a stored secret was sealed with a different BERTH_MASTER_KEY");
    const dataKey = unaes(this.key, Buffer.from(wrapped, "base64"), `key:${context}`);
    return unaes(dataKey, Buffer.from(body, "base64"), context);
  }

  open(sealed: string, context: string) {
    return this.openBuffer(sealed, context).toString();
  }
}
