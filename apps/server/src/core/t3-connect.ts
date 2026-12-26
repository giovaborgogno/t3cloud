import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import * as Schema from "effect/Schema";
import {
  RelayEnvironmentLinkResponse,
  RelayHostRequestHostView,
  RelayPublishResponse,
  type RelayAgentActivityState,
} from "@t3tools/contracts/relay";
import type { Config } from "../config.ts";
import { descriptor, environmentId } from "../gateway/descriptor.ts";

export interface HostKey {
  readonly privateKey: string;
  readonly publicKey: string;
}

export interface EnvironmentLink {
  readonly credential: string;
  readonly issuer: string;
}

export class T3ConnectRefused extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    readonly reason: string | null,
    readonly requestStatus: string | null,
    readonly retryAfterSeconds: number | null,
  ) {
    super(`T3 Connect rejected the request (${[httpStatus, code, reason].filter(Boolean).join(" ")}).`);
  }
}

export class T3ConnectUnavailable extends Error {}

const TIMEOUT_MS = 15_000;
const LINK_TIMEOUT_MS = 60_000;
const PROOF_SECONDS = 300;
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function newHostKey(): HostKey {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return { privateKey: privateKey.trim(), publicKey: publicKey.trim() };
}

export function verificationCode(requestId: string, publicKey: string) {
  const der = createPublicKey(publicKey).export({ type: "spki", format: "der" });
  const thumbprint = createHash("sha256").update(der).digest("base64url");
  const digest = createHash("sha256").update(`t3-host-request-code-v1:${requestId}:${thumbprint}`).digest();
  const bits = BigInt(`0x${digest.subarray(0, 5).toString("hex")}`);
  const code = Array.from({ length: 8 }, (_, index) => CODE_ALPHABET[Number((bits >> BigInt(35 - index * 5)) & 31n)]).join("");
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function signed(key: HostKey, typ: string, claims: Record<string, unknown>) {
  const body = [{ alg: "EdDSA", typ }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  return `${body}.${sign(null, Buffer.from(body), createPrivateKey(key.privateKey)).toString("base64url")}`;
}

function issuedAt(challenge: string) {
  try {
    const { iat } = JSON.parse(Buffer.from(challenge.split(".")[1]!, "base64url").toString()) as { iat?: unknown };
    return Number.isSafeInteger(iat) && (iat as number) > 0 ? (iat as number) : null;
  } catch {
    return null;
  }
}

const withoutSlash = (url: string) => url.replace(/\/+$/, "");
const text = (value: unknown) => (typeof value === "string" ? value : null);

export class T3Connect {
  readonly environmentId: string;
  private readonly closing = new AbortController();

  constructor(private readonly config: Config) {
    this.environmentId = environmentId(config);
  }

  close() {
    this.closing.abort();
  }

  private proof(key: HostKey, typ: string, audience: string, claims: Record<string, unknown>, iat = Math.floor(Date.now() / 1000)) {
    const environmentId = this.environmentId;
    return signed(key, typ, {
      iss: `t3-env:${environmentId}`,
      aud: withoutSlash(audience),
      sub: environmentId,
      jti: randomUUID(),
      iat,
      exp: iat + PROOF_SECONDS,
      environmentId,
      ...claims,
    });
  }

  private async post<A>(schema: Schema.Codec<A, unknown>, path: string, body: unknown, credential?: string, timeoutMs = TIMEOUT_MS): Promise<A> {
    const { response, answer } = await fetch(`${this.config.t3ConnectUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(credential ? { authorization: `Bearer ${credential}` } : {}) },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), this.closing.signal]),
    }).then(
      async (response) => ({ response, answer: (await response.json().catch(() => null)) as Record<string, unknown> | null }),
      () => {
        throw new T3ConnectUnavailable("Could not reach T3 Connect. Try again later.");
      },
    );
    if (response.ok) {
      try {
        return Schema.decodeUnknownSync(schema)(answer);
      } catch {
        throw new T3ConnectUnavailable("t3cloud could not read the response from T3 Connect.");
      }
    }
    const code = text(answer?.code);
    if (response.status >= 500 || response.status === 408 || (code === null && response.status !== 429 && response.status !== 401))
      throw new T3ConnectUnavailable(`T3 Connect is unavailable (HTTP ${response.status}). Try again later.`);
    const retryAfter = Number(answer?.retryAfterSeconds ?? response.headers.get("retry-after") ?? Number.NaN);
    throw new T3ConnectRefused(
      response.status, code ?? "unknown", text(answer?.reason), text(answer?.status),
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    );
  }

  private hostRequest(key: HostKey, path: string, claims: Record<string, unknown>) {
    const proof = this.proof(key, "t3-env-host-request+jwt", this.config.t3ConnectUrl, { environmentPublicKey: key.publicKey, ...claims });
    return this.post(RelayHostRequestHostView, `/v1/host-requests${path}`, { proof });
  }

  ask(key: HostKey, address: string) {
    return this.hostRequest(key, "", {
      action: "create",
      address,
      managedTunnelsEnabled: false,
      reported: {
        hostName: `${new URL(this.config.publicUrl).hostname} (t3cloud)`.slice(0, 128),
        platform: process.platform,
        arch: process.arch,
        version: this.config.t3Version.slice(0, 64),
      },
    });
  }

  poll(key: HostKey, requestId: string) {
    return this.hostRequest(key, `/${encodeURIComponent(requestId)}/poll`, { action: "poll", requestId });
  }

  cancel(key: HostKey, requestId: string) {
    return this.hostRequest(key, `/${encodeURIComponent(requestId)}/cancel`, { action: "cancel", requestId });
  }

  async link(key: HostKey, requestId: string, challenge: string): Promise<EnvironmentLink> {
    const own = `127.0.0.1:${this.config.port}`;
    const proof = this.proof(key, "t3-env-link+jwt", this.config.t3ConnectUrl, {
      challenge,
      descriptor: descriptor(this.config),
      environmentPublicKey: key.publicKey,
      endpoint: { httpBaseUrl: `http://${own}`, wsBaseUrl: `ws://${own}`, providerKind: "manual" },
      origin: { localHttpHost: "127.0.0.1", localHttpPort: this.config.port },
      scopes: ["agent_activity_notifications"],
    }, issuedAt(challenge) ?? undefined);
    const link = await this.post(RelayEnvironmentLinkResponse, `/v1/host-requests/${encodeURIComponent(requestId)}/link`, { proof }, undefined, LINK_TIMEOUT_MS);
    return { credential: link.environmentCredential, issuer: link.relayIssuer };
  }

  publish(key: HostKey, link: EnvironmentLink, threadId: string, state: RelayAgentActivityState | null, jti: string) {
    const proof = this.proof(key, "t3-env-activity+jwt", link.issuer, { jti, threadId, state });
    const path = `/v1/environments/${encodeURIComponent(this.environmentId)}/threads/${encodeURIComponent(threadId)}/agent-activity`;
    return this.post(RelayPublishResponse, path, { state, proof }, link.credential);
  }
}
