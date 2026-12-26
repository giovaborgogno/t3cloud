import { createHash, createPublicKey, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Layer from "effect/Layer";
import * as Jwk from "effect/jose/Jwk";
import * as Jwt from "effect/jose/Jwt";
import {
  RelayAgentActivityPublishProofPayload,
  RelayEnvironmentLinkProofPayload,
  RelayHostRequestActionProofPayload,
  RelayHostRequestCreateProofPayload,
  type RelayAgentActivityState,
} from "@t3tools/contracts/relay";

interface HostRequest {
  readonly id: string;
  readonly publicKey: string;
  readonly environmentId: string;
  readonly proof: typeof RelayHostRequestCreateProofPayload.Type;
  status: string;
  account: string | null;
  challenge: string | null;
}

interface Delivery {
  readonly account: string;
  readonly threadId: string;
  readonly state: RelayAgentActivityState | null;
}

class Refusal {
  constructor(readonly status: number, readonly body: Record<string, unknown>) {}
}

const crypto = Signature.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));
const thumbprint = (pem: string) => createHash("sha256").update(createPublicKey(pem).export({ type: "spki", format: "der" })).digest("base64url");
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as { environmentId: string; environmentPublicKey: string };

export function startRelay() {
  const requests = new Map<string, HostRequest>();
  const links = new Map<string, { account: string; environmentId: string; publicKey: string }>();
  const used = new Set<string>();
  const delivered: Delivery[] = [];
  const attempts: string[] = [];
  let url = "";
  const failures: { status: number; body: Record<string, unknown>; afterApplying?: boolean; meanwhile?: () => Promise<unknown> }[] = [];

  async function verified<S extends Schema.Codec<any, any>>(schema: S, token: string, typ: string, publicKey: string, environmentId: string): Promise<S["Type"]> {
    const check = Jwk.importSpki(publicKey, "EdDSA").pipe(
      Effect.flatMap((key) => Jwt.verify(schema, token, key, { typ, issuer: `t3-env:${environmentId}`, audience: url, maxTokenAge: "5 minutes", clockTolerance: "60 seconds" })),
      Effect.provide(crypto),
    );
    const { claims } = await Effect.runPromise(check as unknown as Effect.Effect<{ claims: S["Type"] }>).catch((error) => {
      throw new Refusal(400, { code: "host_request_invalid", reason: "invalid_proof", detail: String(error) });
    });
    return claims;
  }

  const once = (publicKey: string, jti: string, refusal: Refusal) => {
    const key = `${publicKey} ${jti}`;
    if (used.has(key)) throw refusal;
    used.add(key);
  };
  const viewOf = ({ id, status, challenge }: HostRequest) => ({ requestId: id, status, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), challenge });

  async function create(proof: string) {
    const { environmentId, environmentPublicKey } = claimsOf(proof);
    const claims = await verified(RelayHostRequestCreateProofPayload, proof, "t3-env-host-request+jwt", environmentPublicKey, environmentId);
    once(environmentPublicKey, claims.jti, new Refusal(400, { code: "host_request_invalid", reason: "invalid_proof" }));
    if (claims.address.endsWith("@refused.example")) throw new Refusal(400, { code: "host_request_invalid", reason: "invalid_address", traceId: "x" });
    const request: HostRequest = {
      id: `hr_${randomUUID().replaceAll("-", "")}`, publicKey: environmentPublicKey, environmentId, proof: claims, status: "pending", account: null, challenge: null,
    };
    requests.set(request.id, request);
    return viewOf(request);
  }

  async function act(id: string, action: string, proof: string) {
    const request = requests.get(id);
    if (!request) throw new Refusal(404, { code: "host_request_not_found", traceId: "x" });
    if (action === "link") return link(request, proof);
    const claims = await verified(RelayHostRequestActionProofPayload, proof, "t3-env-host-request+jwt", request.publicKey, request.environmentId);
    once(request.publicKey, claims.jti, new Refusal(400, { code: "host_request_invalid", reason: "invalid_proof" }));
    if (claims.action !== action || claims.requestId !== id) throw new Refusal(400, { code: "host_request_invalid", reason: "invalid_proof" });
    if (action === "cancel") {
      if (request.status !== "pending" && request.status !== "approved") throw new Refusal(409, { code: "host_request_conflict", status: request.status, traceId: "x" });
      Object.assign(request, { status: "cancelled", challenge: null });
    }
    return viewOf(request);
  }

  async function link(request: HostRequest, proof: string) {
    const claims = await verified(RelayEnvironmentLinkProofPayload, proof, "t3-env-link+jwt", request.publicKey, request.environmentId);
    if (request.status !== "approved" || claims.challenge !== request.challenge)
      throw new Refusal(400, { code: "environment_link_proof_invalid", reason: "challenge_invalid", traceId: "x" });
    if (claims.environmentPublicKey !== request.publicKey || claims.descriptor.environmentId !== request.environmentId || claims.scopes.join() !== "agent_activity_notifications")
      throw new Refusal(400, { code: "environment_link_proof_invalid", reason: "invalid_signature_or_scope", traceId: "x" });
    const account = request.account!;
    if ([...links.values()].some((other) => other.account === account && other.environmentId === request.environmentId && other.publicKey !== request.publicKey))
      throw new Refusal(400, { code: "environment_link_proof_invalid", reason: "environment_key_mismatch", traceId: "x" });
    for (const [credential, other] of links) if (other.publicKey === request.publicKey) links.delete(credential);
    const environmentCredential = `cred_${randomUUID()}`;
    links.set(environmentCredential, { account, environmentId: request.environmentId, publicKey: request.publicKey });
    Object.assign(request, { status: "linked", challenge: null });
    return {
      ok: true, cloudUserId: account, environmentId: request.environmentId, endpoint: claims.endpoint, endpointRuntime: null,
      relayIssuer: url, environmentCredential, cloudMintPublicKey: "unused",
    };
  }

  async function publish(environmentId: string, threadId: string, credential: string, body: { state: RelayAgentActivityState | null; proof: string }) {
    const link = links.get(credential);
    if (link?.environmentId !== environmentId) throw new Refusal(401, { code: "auth_invalid", reason: "not_authorized", traceId: "x" });
    const claims = await verified(RelayAgentActivityPublishProofPayload, body.proof, "t3-env-activity+jwt", link.publicKey, environmentId);
    if (claims.threadId !== threadId || JSON.stringify(claims.state) !== JSON.stringify(body.state))
      throw new Refusal(400, { code: "agent_activity_publish_proof_invalid", reason: "invalid_signature_or_payload", traceId: "x" });
    once(link.publicKey, claims.jti, new Refusal(400, { code: "agent_activity_publish_proof_invalid", reason: "replayed_nonce", traceId: "x" }));
    delivered.push({ account: link.account, threadId, state: body.state });
    return { ok: true, deliveries: body.state ? [{ deviceId: "phone", kind: "push_notification", ok: true, queued: true, apnsStatus: null, apnsReason: null, apnsId: null }] : [] };
  }

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request): Promise<Response> => {
      const parts = new URL(request.url).pathname.split("/").slice(1).map(decodeURIComponent);
      attempts.push(parts.join("/"));
      const failure = failures.shift();
      await failure?.meanwhile?.();
      try {
        if (failure && !failure.afterApplying) throw new Refusal(failure.status, failure.body);
        const body = (await request.json()) as { proof: string; state: RelayAgentActivityState | null };
        const answer = parts[1] === "host-requests"
          ? await (parts.length === 2 ? create(body.proof) : act(parts[2]!, parts[3]!, body.proof))
          : await publish(parts[2]!, parts[4]!, request.headers.get("authorization")?.replace("Bearer ", "") ?? "", body);
        if (failure) throw new Refusal(failure.status, failure.body);
        return Response.json(answer);
      } catch (error) {
        if (error instanceof Refusal) return Response.json(error.body, { status: error.status });
        return Response.json({ detail: String(error) }, { status: 500 });
      }
    },
  });
  url = `http://127.0.0.1:${server.port}`;

  return {
    url,
    requests,
    delivered,
    attempts,
    failures,
    latest: () => [...requests.values()].at(-1)!,
    codeOf: ({ id, publicKey }: HostRequest) => {
      const digest = createHash("sha256").update(`t3-host-request-code-v1:${id}:${thumbprint(publicKey)}`).digest();
      const bits = [...digest.subarray(0, 5)].map((byte) => byte.toString(2).padStart(8, "0")).join("");
      const code = bits.match(/.{5}/g)!.map((five) => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[Number.parseInt(five, 2)]).join("");
      return `${code.slice(0, 4)}-${code.slice(4)}`;
    },
    approve: (request: HostRequest, account: string) => {
      const challenge = ["e30", Buffer.from(JSON.stringify({ iat: Math.floor(Date.now() / 1000), jti: randomUUID() })).toString("base64url"), "x"].join(".");
      Object.assign(request, { status: "approved", account, challenge });
    },
    unlink: (account: string) => {
      for (const [credential, link] of links) if (link.account === account) links.delete(credential);
    },
    stop: () => server.stop(true),
  };
}

export type FakeRelay = ReturnType<typeof startRelay>;
