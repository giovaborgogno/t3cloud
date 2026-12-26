import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const REPOSITORY = "pingdotgg/t3code";
const [CONFIG, SERVER_PACKAGE, PIN] = ["apps/server/src/config.ts", "apps/server/package.json", "T3_PIN"].map((path) => join(root, path)) as [string, string, string];

const flag = (name: string) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};

async function json<T>(url: string) {
  const response = await fetch(url, { headers: { "user-agent": "t3cloud" }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return (await response.json()) as T;
}

function run(...command: string[]) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command, { cwd: root });
  if (exitCode) throw new Error(`${command.join(" ")} failed:\n${stdout}${stderr}`);
  return stdout.toString().trim();
}

function replaceOnce(path: string, from: string, to: string) {
  const text = readFileSync(path, "utf8");
  if (text.split(from).length !== 2) throw new Error(`${path} should name ${from} exactly once`);
  writeFileSync(path, text.replace(from, to));
}

const current = (JSON.parse(readFileSync(SERVER_PACKAGE, "utf8")) as { devDependencies: { t3: string } }).devDependencies.t3;
const version = flag("--version") ?? (await json<{ nightly: string }>("https://registry.npmjs.org/-/package/t3/dist-tags")).nightly;
if (!/^\d+\.\d+\.\d+[\w.-]*$/.test(version)) throw new Error(`${version} is not a T3 Code version`);

if (Bun.semver.order(version, current) <= 0) {
  console.log(`T3 Code ${current} is the latest nightly`);
  process.exit(0);
}

const tag = `refs/tags/v${version}`;
const refs = run("git", "ls-remote", `https://github.com/${REPOSITORY}`, tag, `${tag}^{}`).split("\n").map((line) => line.split("\t"));
const sha = (refs.find(([, name]) => name === `${tag}^{}`) ?? refs.find(([, name]) => name === tag))?.[0];
if (!sha) throw new Error(`T3 Code has no tag v${version}`);
const before = readFileSync(PIN, "utf8").trim();
writeFileSync(PIN, `${sha}\n`);
replaceOnce(CONFIG, current, version);
replaceOnce(SERVER_PACKAGE, current, version);
run("bun", "scripts/t3-vendor.ts");
run("bun", "install");
const inventory = run("bun", "scripts/t3-inventory.ts");
run("bun", "scripts/generate.ts");
const changes = inventory.split("\n").slice(1).map((line) => line.trim());

console.log(`T3 Code ${current} -> ${version}\n${inventory}`);
const summary = flag("--summary");
if (summary)
  writeFileSync(summary, [
    `Update the T3 Code server and its contracts from \`${current}\` to \`${version}\`.`,
    "",
    `[Compare the two T3 Code revisions](https://github.com/${REPOSITORY}/compare/${before}...${sha})`,
    "",
    "## Gateway changes",
    "",
    ...(changes.length ? ["```diff", ...changes, "```", "", "Review the changes above. Add a gateway test before allowing a method or route marked `deny`."] : ["The gateway inventory is unchanged."]),
    "",
  ].join("\n"));
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
