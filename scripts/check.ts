import { env } from "node:process";

type Step = [name: string, command: string[]];

const steps: Step[] = [
  ["types", ["bun", "check", "--no-script"]],
  ["no comments", ["bun", "scripts/no-comments.ts"]],
  ["generated reference", ["bun", "scripts/generate.ts", "--check"]],
  ["T3 vendor pin", ["bun", "scripts/t3-vendor.ts", "--check"]],
  ["T3 inventory", ["bun", "scripts/t3-inventory.ts", "--check"]],
  ["web build", ["bun", "run", "--cwd", "apps/web", "build"]],
];
const tests: Step = ["tests", ["bun", "run", "test"]];

async function passes([name, command]: Step) {
  const started = performance.now();
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", env });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`${exitCode ? "FAIL" : "ok  "}  ${name} (${seconds}s)`);
  if (exitCode) console.log(`${stdout}${stderr}`.split("\n").slice(-60).join("\n"));
  return exitCode === 0;
}

const results = await Promise.all(steps.map(passes));
if (!process.argv.includes("--without-tests")) results.push(await passes(tests));
process.exit(results.every(Boolean) ? 0 : 1);
