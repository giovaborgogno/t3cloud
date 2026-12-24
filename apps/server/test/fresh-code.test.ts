import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fastForwardCommand, fetchCommand, followsABranch, movedForward } from "../src/core/fresh-code.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "t3cloud-fresh-")));
const origin = join(folder, "origin");
const environment = {
  PATH: process.env.PATH!, HOME: folder, GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
const sh = (command: string) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(["bash", "-c", command], { cwd: folder, env: environment });
  if (exitCode) throw new Error(String(stderr));
  return String(stdout);
};
const push = (content: string) => {
  writeFileSync(join(origin, "file"), content);
  sh("git -C origin add file && git -C origin commit -qm change");
};
const freshen = (...names: string[]) => {
  const checkouts = names.map((name) => ({ path: join(folder, name), ref: null }));
  sh(fetchCommand(checkouts));
  return movedForward(sh(fastForwardCommand(checkouts)));
};
const content = (name: string) => readFileSync(join(folder, name, "file"), "utf8");

beforeAll(() => {
  sh("git init -q -b main origin");
  push("one");
  for (const name of ["clean", "edited", "ahead", "detached", "lost"]) sh(`git clone -q origin ${name}`);
  writeFileSync(join(folder, "edited", "file"), "changed by the setup script");
  sh("git -C ahead commit -q --allow-empty -m local && git -C detached checkout -q --detach && git -C lost remote set-url origin /nowhere");
  push("two");
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a clean checkout moves to the newest commit once", () => {
  expect(freshen("clean")).toBe(true);
  expect(content("clean")).toBe("two");
  expect(freshen("clean")).toBe(false);
});

test("a checkout that can't move forward keeps its files, and doesn't hold back another", () => {
  sh("git clone -q origin other && git -C other reset -q --hard HEAD~1");
  expect(freshen("edited", "ahead", "detached", "lost")).toBe(false);
  expect(["edited", "ahead", "detached", "lost"].map(content)).toEqual(["changed by the setup script", "one", "one", "one"]);
  expect(freshen("lost", "other")).toBe(true);
  expect(content("other")).toBe("two");
});

test("a repository pinned to a commit stays there", () => {
  expect([null, "main", "0123abc", "0123456789012345678901234567890123456789"].map((ref) => followsABranch({ ref }))).toEqual([true, true, false, false]);
});
