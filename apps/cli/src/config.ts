import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface Saved {
  readonly url: string;
  readonly token: string;
}

export function credentialsPath(env: Record<string, string | undefined> = process.env) {
  const base = env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "berth", "credentials.json");
}

export function readSaved(env: Record<string, string | undefined> = process.env): Saved | null {
  const path = credentialsPath(env);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Saved;
  } catch {
    return null;
  }
}

export function writeSaved(saved: Saved | null, env: Record<string, string | undefined> = process.env) {
  const path = credentialsPath(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, saved ? `${JSON.stringify(saved, null, 2)}\n` : "{}\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}
