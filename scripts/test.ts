import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const TIMINGS = "apps/server/test/timings.json";
const FOLDERS = ["apps/web/test", "apps/server/test"];
const UNTIMED_MS = 60_000;

export function testFiles() {
  return FOLDERS.flatMap((folder) => [...new Bun.Glob(`${folder}/**/*.test.{ts,tsx}`).scanSync(ROOT)]).sort();
}

export function shards(files: readonly string[], timings: Readonly<Record<string, number>>, count: number) {
  const costOf = (file: string) => timings[file] ?? UNTIMED_MS;
  const groups = Array.from({ length: count }, () => ({ files: [] as string[], cost: 0 }));
  for (const file of [...files].sort((a, b) => costOf(b) - costOf(a) || a.localeCompare(b))) {
    const lightest = groups.reduce((least, group) => (group.cost < least.cost ? group : least));
    lightest.files.push(file);
    lightest.cost += costOf(file);
  }
  return groups.map((group) => group.files);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const wanted = args.find((arg) => arg.startsWith("--shard="));
  const [index, count] = wanted ? wanted.slice("--shard=".length).split("/").map(Number) : [1, 1];
  if (!Number.isInteger(index) || !Number.isInteger(count) || index! < 1 || index! > count!) throw new Error(`${wanted} is not a shard like --shard=1/8`);
  const { files: timings } = await Bun.file(join(ROOT, TIMINGS)).json() as { files: Record<string, number> };
  const files = shards(testFiles(), timings, count!)[index! - 1]!;
  const run = Bun.spawn(
    ["bun", "test", "--parallel=4", "--timeout=30000", `--timings=${TIMINGS}`, ...args.filter((arg) => arg !== wanted), ...files.map((file) => `./${file}`)],
    { cwd: ROOT, stdio: ["inherit", "inherit", "inherit"] },
  );
  process.exit(await run.exited);
}
