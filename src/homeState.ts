import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Store } from "./store.ts";

const PLAIN = [
  "userdata/settings.json",
  "userdata/keybindings.json",
  "userdata/environment-id",
  "userdata/anonymous-id",
];
const DATABASES = ["userdata/server-owner.sqlite", "userdata/statev2.sqlite"];
const SECRETS = "userdata/secrets";

function read(baseDir: string) {
  const files: Array<{ path: string; content: Buffer }> = [];
  for (const path of PLAIN) {
    const full = join(baseDir, path);
    if (existsSync(full)) files.push({ path, content: readFileSync(full) });
  }
  const secrets = join(baseDir, SECRETS);
  if (existsSync(secrets))
    for (const name of readdirSync(secrets))
      files.push({ path: `${SECRETS}/${name}`, content: readFileSync(join(secrets, name)) });
  for (const path of DATABASES) {
    const content = snapshotDatabase(join(baseDir, path));
    if (content) files.push({ path, content });
  }
  return files;
}

function snapshotDatabase(full: string) {
  if (!existsSync(full) || statSync(full).size === 0) return null;
  const scratch = mkdtempSync(join(tmpdir(), "berth-"));
  try {
    const copy = join(scratch, "copy.sqlite");
    copyFileSync(full, copy);
    for (const suffix of ["-wal", "-journal"])
      if (existsSync(`${full}${suffix}`)) copyFileSync(`${full}${suffix}`, `${copy}${suffix}`);
    const compact = join(scratch, "compact.sqlite");
    const database = new Database(copy);
    try {
      const [check] = database.query("pragma quick_check").values();
      if (check?.[0] !== "ok") return null;
      database.run(`VACUUM INTO '${compact}'`);
    } finally {
      database.close();
    }
    return readFileSync(compact);
  } catch (error) {
    console.error(`[berth] skipped saving ${full} this round: ${error}`);
    return null;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function restoreHome(store: Store, baseDir: string) {
  const files = await store.homeFiles();
  for (const file of files) {
    const full = join(baseDir, file.path);
    mkdirSync(dirname(full), { recursive: true });
    for (const suffix of ["-wal", "-shm"]) rmSync(`${full}${suffix}`, { force: true });
    writeFileSync(full, file.content, { mode: 0o600 });
  }
  return files.length;
}

export function keepHome(store: Store, baseDir: string, everyMs = 30_000) {
  const seen = new Map<string, string>();
  let running: Promise<void> = Promise.resolve();
  const save = () => {
    running = running.then(async () => {
      const changed = read(baseDir).filter((file) => {
        const digest = createHash("sha256").update(file.content).digest("hex");
        if (seen.get(file.path) === digest) return false;
        seen.set(file.path, digest);
        return true;
      });
      if (changed.length) await store.saveHomeFiles(changed);
    });
    return running.catch((error) => console.error(`[berth] could not save hub state: ${error}`));
  };
  const timer = setInterval(() => void save(), everyMs);
  return {
    save,
    stop: () => clearInterval(timer),
  };
}
