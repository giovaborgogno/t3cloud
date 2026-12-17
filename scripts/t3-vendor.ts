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
};

function recordedPin() {
  const file = join(target, "PIN");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
}

if (check) {
  const recorded = recordedPin();
  if (recorded !== pin) {
    console.error(`t3/ was vendored from ${recorded ?? "nothing"}, T3_PIN is ${pin}: run bun run t3:vendor`);
    process.exit(1);
  }
  console.log(`t3/ matches T3_PIN ${pin}`);
  process.exit(0);
}

const head = Bun.spawnSync(["git", "-C", source, "rev-parse", "HEAD"]).stdout.toString().trim();
if (head !== pin) {
  console.error(`vendor/t3code is at ${head || "nothing"}, expected ${pin}: run bun run setup first`);
  process.exit(1);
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
