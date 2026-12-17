import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

function packageDir(name: string, from: string): string {
  const candidate = join(from, "node_modules", name);
  if (existsSync(join(candidate, "package.json"))) return candidate;
  const parent = dirname(from);
  if (parent === from) throw new Error(`cannot find ${name}`);
  return packageDir(name, parent);
}

const result = await Bun.build({
  entrypoints: ["src/cli.ts"],
  outdir: process.argv[2] ?? "out",
  target: "bun",
  plugins: [
    {
      name: "bundle-ws",
      setup(build) {
        build.onLoad({ filter: /platform-node-shared[\\/]dist[\\/]NodeWS\.js$/ }, (args) => ({
          contents: `export * from ${JSON.stringify(join(packageDir("ws", dirname(args.path)), "wrapper.mjs"))};`,
          loader: "js",
        }));
      },
    },
  ],
});
for (const log of result.logs) console.error(log);
if (!result.success) process.exit(1);
for (const output of result.outputs) console.log(`${output.path} ${output.size} bytes`);
