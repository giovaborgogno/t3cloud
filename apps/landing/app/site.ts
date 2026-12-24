const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const origin = process.env.SITE_URL || (host ? `https://${host}` : "http://localhost:3000");

export const site = new URL("/", origin);
export const indexable = process.env.VERCEL_ENV !== "preview" && site.protocol === "https:";
export const title = "t3cloud — Unofficial cloud environments for T3 Code";
export const description = "Run Codex and Claude Code in isolated cloud sandboxes, one per T3 Code thread. Switch agents mid-thread and keep working with your laptop closed.";
