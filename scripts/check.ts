const steps: Array<[string, string[]]> = [
  ["types", ["bun", "check", "--no-script"]],
  ["no comments", ["bun", "scripts/no-comments.ts"]],
  ["generated reference", ["bun", "scripts/generate.ts", "--check"]],
  ["T3 vendor pin", ["bun", "scripts/t3-vendor.ts", "--check"]],
  ["T3 inventory", ["bun", "scripts/t3-inventory.ts", "--check"]],
  ["web build", ["bun", "run", "--cwd", "apps/web", "build"]],
  ["tests", ["bun", "test", "./apps/web/test", "./apps/server/test"]],
];

let failed = 0;
for (const [name, command] of steps) {
  const started = performance.now();
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe", env: process.env });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (result.exitCode === 0) console.log(`ok    ${name} (${seconds}s)`);
  else {
    failed++;
    console.log(`FAIL  ${name} (${seconds}s)`);
    console.log(`${result.stdout.toString()}${result.stderr.toString()}`.split("\n").slice(-60).join("\n"));
  }
}
process.exit(failed ? 1 : 0);
