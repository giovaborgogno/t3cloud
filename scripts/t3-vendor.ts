import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");
const pin = readFileSync(join(root, "T3_PIN"), "utf8").trim();
const source = join(root, "vendor", "t3code");
const target = join(root, "t3");
const check = process.argv.includes("--check");

const runtimeFiles: Record<string, string> = {
  "socketFrameParts.ts": "packages/shared/src/socketFrameParts.ts",
  "socketHeartbeat.ts": "apps/server/src/socketHeartbeat.ts",
  "OutputProtocol.ts": "apps/server/src/terminal/OutputProtocol.ts",
  "serverSettings.ts": "packages/shared/src/serverSettings.ts",
  "backgroundActivitySettings.ts": "packages/shared/src/backgroundActivitySettings.ts",
  "model.ts": "packages/shared/src/model.ts",
  "schemaJson.ts": "packages/shared/src/schemaJson.ts",
  "Struct.ts": "packages/shared/src/Struct.ts",
  "Array.ts": "packages/shared/src/Array.ts",
};

function recordedPin() {
  const file = join(target, "PIN");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
}

function vendoredFiles(from: string, to: string, out: [string, string][] = []) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const here = join(from, entry.name);
    const there = join(to, entry.name);
    if (entry.isDirectory()) vendoredFiles(here, there, out);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push([here, there]);
  }
  return out;
}

function editedFiles() {
  const head = Bun.spawnSync(["git", "-C", source, "rev-parse", "HEAD"]).stdout.toString().trim();
  if (head !== pin) return null;
  const pairs = [
    ...vendoredFiles(join(source, "packages/contracts/src"), join(target, "contracts", "src")),
    ...Object.entries(runtimeFiles).map(([name, from]): [string, string] => [join(source, from), join(target, "shared", "src", name)]),
  ];
  return pairs
    .filter(([from, to]) => !existsSync(to) || readFileSync(from, "utf8") !== readFileSync(to, "utf8"))
    .map(([, to]) => to.slice(root.length + 1));
}

if (check) {
  const recorded = recordedPin();
  if (recorded !== pin) {
    console.error(`t3/ was vendored from ${recorded ?? "nothing"}, T3_PIN is ${pin}: run bun run t3:vendor`);
    process.exit(1);
  }
  const edited = editedFiles();
  if (edited?.length) {
    console.error(`t3/ differs from T3 Code ${pin} in ${edited.join(", ")}: run bun run t3:vendor`);
    process.exit(1);
  }
  console.log(`t3/ matches T3_PIN ${pin}${edited ? "" : " (no checkout at the pin to compare files with)"}`);
  process.exit(0);
}

const git = (...args: string[]) => {
  const result = Bun.spawnSync(["git", "-C", source, ...args], { env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" } });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
};
mkdirSync(source, { recursive: true });
if (!existsSync(join(source, ".git"))) {
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/pingdotgg/t3code");
}
const head = Bun.spawnSync(["git", "-C", source, "rev-parse", "HEAD"]).stdout.toString().trim();
if (head !== pin) {
  git("fetch", "-q", "--depth", "1", "origin", pin);
  git("checkout", "-q", "FETCH_HEAD");
}

const contracts = join(target, "contracts", "src");
rmSync(contracts, { recursive: true, force: true });
mkdirSync(contracts, { recursive: true });
const copyTree = (from: string, to: string) => {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const here = join(from, entry.name);
    const there = join(to, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(there, { recursive: true });
      copyTree(here, there);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      cpSync(here, there);
    }
  }
};
copyTree(join(source, "packages/contracts/src"), contracts);

const shared = join(target, "shared", "src");
rmSync(shared, { recursive: true, force: true });
mkdirSync(shared, { recursive: true });
for (const [name, from] of Object.entries(runtimeFiles)) {
  mkdirSync(dirname(join(shared, name)), { recursive: true });
  cpSync(join(source, from), join(shared, name));
}

cpSync(join(source, "LICENSE"), join(target, "LICENSE"));
writeFileSync(join(target, "PIN"), `${pin}\n`);
console.log(`vendored T3 Code ${pin} into t3/`);
