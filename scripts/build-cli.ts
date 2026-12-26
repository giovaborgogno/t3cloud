import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const out = join(root, "dist", "cli");
const TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64"] as const;

export function compileCli(version: string, outfile: string, target?: string) {
  const { exitCode, stderr } = Bun.spawnSync([
    "bun", "build", "--compile", "--minify", "--no-compile-autoload-bunfig", "--no-compile-autoload-dotenv",
    ...(target ? [`--target=${target}`] : []),
    `--define=process.env.T3CLOUD_CLI_VERSION=${JSON.stringify(version)}`,
    join(root, "apps/cli/src/main.ts"), "--outfile", outfile,
  ], { cwd: root });
  if (exitCode) throw new Error(`could not build ${outfile}: ${stderr}`);
}

if (import.meta.main) {
  const version = process.argv[2]?.replace(/^v/, "");
  if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) throw new Error("usage: bun scripts/build-cli.ts v<major>.<minor>.<patch>");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const checksums: string[] = [];
  for (const target of TARGETS) {
    const name = `t3cloud-${target}${target.startsWith("windows") ? ".exe" : ""}`;
    compileCli(version, join(out, name), `bun-${target}${target.endsWith("x64") ? "-baseline" : ""}`);
    const hash = new Bun.CryptoHasher("sha256").update(await Bun.file(join(out, name)).arrayBuffer()).digest("hex");
    checksums.push(`${hash}  ${name}`);
    console.log(`built ${name}`);
  }
  await Bun.write(join(out, "SHA256SUMS"), `${checksums.join("\n")}\n`);
}
