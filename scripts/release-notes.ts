import { join } from "node:path";

export function notesOf(changelog: string, version: string) {
  const sections = changelog.split(/^## /m).slice(1);
  const section = sections.find((text) => text.startsWith(`[${version}]`));
  const notes = section?.split("\n").slice(1).join("\n").trim();
  if (!notes) throw new Error(`CHANGELOG.md has no notes for ${version}`);
  return notes.replace(/\n\[[^\]]+\]: \S+$/gm, "").trim();
}

const stable = (tag: string) => /^v\d+\.\d+\.\d+$/.test(tag);

export function isLatest(tag: string, tags: readonly string[]) {
  return stable(tag) && tags.filter(stable).every((other) => Bun.semver.order(tag.slice(1), other.slice(1)) >= 0);
}

if (import.meta.main) {
  const version = process.argv[2]?.replace(/^v/, "");
  if (!version) throw new Error("usage: bun scripts/release-notes.ts v<version> [--is-latest < tags]");
  if (process.argv[3] === "--is-latest") console.log(isLatest(`v${version}`, (await Bun.stdin.text()).split("\n")));
  else console.log(notesOf(await Bun.file(join(import.meta.dir, "..", "CHANGELOG.md")).text(), version));
}
