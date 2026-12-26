const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const origin = process.env.SITE_URL || (host ? `https://${host}` : "http://localhost:3000");

export const site = new URL("/", origin);
export const indexable = process.env.VERCEL_ENV !== "preview" && site.protocol === "https:";
export const deployUrl = "https://railway.com/new/template/Afx8pR";
export const repoUrl = "https://github.com/giovaborgogno/t3cloud";
export const title = "t3cloud — Cloud environments for T3 Code";
export const description = "Each T3 Code thread runs in its own cloud sandbox, with its own CPU, memory and disk. Use Claude or Codex. Open source and self-hosted.";
