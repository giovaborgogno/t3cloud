import { createHmac, timingSafeEqual } from "node:crypto";

export interface OAuthClient {
  readonly name: string;
  readonly redirects: readonly string[];
}

const MAX_REDIRECTS = 10;
const MAX_REDIRECT_CHARS = 512;
const MAX_NAME_CHARS = 100;

export function signer(label: string, masterKey: string | undefined) {
  const sign = (payload: string) => createHmac("sha256", `${label}:${masterKey ?? ""}`).update(payload).digest("base64url");
  return {
    seal: (value: string) => {
      const payload = Buffer.from(value).toString("base64url");
      return `${payload}.${sign(payload)}`;
    },
    open: (sealed: string) => {
      const [payload = "", signature = "", ...rest] = sealed.split(".");
      const [given, expected] = [Buffer.from(signature), Buffer.from(sign(payload))];
      if (rest.length || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      return Buffer.from(payload, "base64url").toString();
    },
  };
}

export function isLoopbackRedirect(uri: string) {
  const url = URL.parse(uri);
  return url !== null && url.protocol === "http:" && !url.username && !url.password && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}

export class OAuthClients {
  private readonly signer;

  constructor(label: string, masterKey: string | undefined, private readonly allowsRedirect: (uri: string) => boolean) {
    this.signer = signer(label, masterKey);
  }

  register(name: unknown, redirects: unknown, fallbackName: string) {
    const allowed = (uri: unknown): uri is string =>
      typeof uri === "string" && uri.length <= MAX_REDIRECT_CHARS && !uri.includes("#") && this.allowsRedirect(uri);
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > MAX_REDIRECTS || !redirects.every(allowed)) return null;
    const client: OAuthClient = {
      name: [...(typeof name === "string" ? name : "").trim()].slice(0, MAX_NAME_CHARS).join("") || fallbackName,
      redirects,
    };
    return { id: this.signer.seal(JSON.stringify({ v: 1, n: client.name, r: client.redirects })), client };
  }

  read(id: string): OAuthClient | null {
    const payload = this.signer.open(id);
    if (payload === null) return null;
    const { n, r } = JSON.parse(payload) as { n: string; r: string[] };
    return { name: n, redirects: r };
  }
}
