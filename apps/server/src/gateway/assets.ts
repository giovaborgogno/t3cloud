import { createHmac, timingSafeEqual } from "node:crypto";

const PREFIX = "/api/assets/";
const HELD_PREFIX = `${PREFIX}held.`;
const ATTACHMENT_ID = /^([a-z0-9_]+(?:-[a-z0-9_]+)*)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-[a-z0-9]{1,10})?$/i;

export const ASSET_SAFETY = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
};

export const heldAssetUrl = (token: string, name: string) => `${HELD_PREFIX}${token}/${encodeURIComponent(name).replace(/^\.{1,2}$/, "file")}`;

export const heldAssetToken = (path: string) => path.startsWith(HELD_PREFIX) ? path.slice(HELD_PREFIX.length).split("/")[0]! : null;

export const isPendingAttachment = (id: string) => ATTACHMENT_ID.exec(id)?.[1]?.toLowerCase() === "pending";

export function threadOfAttachment(id: string) {
  const thread = ATTACHMENT_ID.exec(id)?.[1];
  return thread?.replace(/^thread-(?:import-(?=[0-9a-f]{32}$)|subagent-(?=[0-9a-f]{16}$))/, (prefix) => prefix.replaceAll("-", ":")) ?? null;
}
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
    case "attachment": {
      const threadId = threadOfAttachment(String(value.attachmentId));
      return threadId ? { threadId } : null;
    }
    case "draft-workspace-file":
    case "project-favicon":
    case "github-media":
      return typeof value.cwd === "string" ? { cwd: value.cwd } : null;
    default:
      return null;
  }
}
