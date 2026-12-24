const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const origin = process.env.SITE_URL || (host ? `https://${host}` : "http://localhost:3000");

export const site = new URL("/", origin);
export const indexable = process.env.VERCEL_ENV !== "preview" && site.protocol === "https:";
export const deployUrl = "https://railway.com/new/template/Afx8pR";
export const repoUrl = "https://github.com/giovaborgogno/t3cloud";
export const title = "t3cloud — Cloud environments for T3 Code";
export const description = "Run Codex and Claude Code in isolated cloud sandboxes, one per T3 Code thread. Switch agents mid-thread and keep working with your laptop closed.";
