import { describeOperations, openApi, operations } from "@t3cloud/contract";
import { sandboxProviderTable } from "./sandbox-provider-table.ts";

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const files = {
  "docs/reference/operations.json": json(describeOperations(operations)),
  "docs/reference/openapi.json": json(openApi(operations, "2")),
  "docs/reference/sandbox-providers.md": sandboxProviderTable(),
};

const check = process.argv.includes("--check");
let stale = 0;
for (const [path, text] of Object.entries(files)) {
  const target = new URL(`../${path}`, import.meta.url).pathname;
  const current = (await Bun.file(target).exists()) ? await Bun.file(target).text() : "";
  if (current === text) continue;
  if (check) {
    console.log(`${path} is out of date; run bun run generate`);
    stale++;
  } else {
    await Bun.write(target, text);
    console.log(`wrote ${path}`);
  }
}
process.exit(stale ? 1 : 0);
