import { join } from "node:path";

export function notesOf(changelog: string, version: string) {
  const sections = changelog.split(/^## /m).slice(1);
  const section = sections.find((text) => text.startsWith(`[${version}]`));
  const notes = section?.split("\n").slice(1).join("\n").trim();
  if (!notes) throw new Error(`CHANGELOG.md has no notes for ${version}`);
  return notes.replace(/\n\[[^\]]+\]: \S+$/gm, "").trim();
}

if (import.meta.main) {
  const version = process.argv[2]?.replace(/^v/, "");
  if (!version) throw new Error("usage: bun scripts/release-notes.ts v<version>");
  console.log(notesOf(await Bun.file(join(import.meta.dir, "..", "CHANGELOG.md")).text(), version));
}
