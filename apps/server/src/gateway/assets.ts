import { createHmac, timingSafeEqual } from "node:crypto";

const PREFIX = "/api/assets/";
const VERSION = "b1";

const signatureOf = (key: string, threadId: string, token: string) =>
  createHmac("sha256", `t3cloud-assets:${key}`).update(`${threadId}\u0000${token}`).digest("base64url");

export function wrapAssetUrl(key: string, threadId: string, relativeUrl: string) {
  if (!relativeUrl.startsWith(PREFIX)) return null;
  const rest = relativeUrl.slice(PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const token = rest.slice(0, slash);
  const name = rest.slice(slash + 1);
  return `${PREFIX}${VERSION}.${threadId}.${token}.${signatureOf(key, threadId, token)}/${name}`;
}

export function unwrapAssetPath(key: string, path: string) {
  if (!path.startsWith(PREFIX)) return null;
  const rest = path.slice(PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const wrapped = rest.slice(0, slash);
  const name = rest.slice(slash + 1);
  if (!wrapped.startsWith(`${VERSION}.`)) return null;
  const body = wrapped.slice(VERSION.length + 1);
  const firstDot = body.indexOf(".");
  const lastDot = body.lastIndexOf(".");
  if (firstDot <= 0 || lastDot <= firstDot + 1) return null;
  const threadId = body.slice(0, firstDot);
  const token = body.slice(firstDot + 1, lastDot);
  const given = Buffer.from(body.slice(lastDot + 1));
  const expected = Buffer.from(signatureOf(key, threadId, token));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return { threadId, upstreamPath: `${PREFIX}${token}/${name}` };
}

export function assetThread(resource: unknown): { threadId: string } | { cwd: string } | null {
  if (!resource || typeof resource !== "object") return null;
  const value = resource as Record<string, unknown>;
  switch (value._tag) {
    case "workspace-file":
    case "media-file":
    case "tool-output-image":
      return typeof value.threadId === "string" ? { threadId: value.threadId } : null;
    case "draft-workspace-file":
    case "project-favicon":
    case "github-media":
      return typeof value.cwd === "string" ? { cwd: value.cwd } : null;
    default:
      return null;
  }
}
