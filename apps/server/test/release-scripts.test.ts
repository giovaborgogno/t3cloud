import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileCli } from "../../../scripts/build-cli.ts";
import { isLatest } from "../../../scripts/release-notes.ts";

const BOT = "41898282+github-actions[bot]@users.noreply.github.com";
const FAKE_GH = `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
if (args[1] !== "list") {
  appendFileSync(process.env.GH_CALLS, args.slice(0, 3).join(" ") + "\\n");
} else {
  const ours = JSON.parse(readFileSync(process.env.GH_PULLS, "utf8"))
    .filter((pull) => flag("--state") === "all" || pull.state === "open")
    .filter((pull) => !flag("--jq").includes("select(.isCrossRepository | not)") || !pull.isCrossRepository);
  const wanted = /headRefOid == "(\\w+)"/.exec(flag("--jq"))?.[1];
  console.log(wanted ? ours.some((pull) => pull.headRefOid === wanted) : (ours[0]?.number ?? ""));
}
`;

let folder: string;
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "t3cloud-scripts-"));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

type Pull = { number: number; state: "open" | "closed"; headRefOid: string; isCrossRepository: boolean };

function repository(name: string) {
  const root = join(folder, name);
  const [origin, clone, bin, calls, pulls] = ["origin.git", "clone", "bin", "calls", "pulls.json"].map((part) => join(root, part)) as [string, string, string, string, string];
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  const env = {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_CALLS: calls, GH_PULLS: pulls, GITHUB_REF_NAME: "main",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
  };
  const run = (cwd: string, ...command: string[]) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync(command, { cwd, env });
    if (exitCode) throw new Error(`${command.join(" ")}: ${stderr}`);
    return stdout.toString().trim();
  };
  const git = (...args: string[]) => run(clone, "git", ...args);
  const commit = (email: string, message: string) => git("-c", "user.name=someone", "-c", `user.email=${email}`, "commit", "-qam", message);
  run(root, "git", "init", "-q", "--bare", "-b", "main", origin);
  run(root, "git", "clone", "-q", origin, clone);
  git("switch", "-qc", "main");
  writeFileSync(join(clone, "T3_PIN"), "old\n");
  git("add", "--all");
  commit("someone@example.com", "start");
  git("push", "-q", "origin", "main");
  return {
    git, commit, clone,
    tip: () => git("ls-remote", "origin", "refs/heads/t3-nightly").split("\t")[0] ?? "",
    propose(version: string, open: Pull[] = []) {
      rmSync(calls, { force: true });
      writeFileSync(pulls, JSON.stringify(open));
      git("switch", "-q", "main");
      writeFileSync(join(clone, "T3_PIN"), `${version}\n`);
      git("add", "--all");
      const said = run(clone, "bash", join(import.meta.dir, "../../../scripts/propose-t3-update.sh"), version, join(clone, "T3_PIN"));
      git("reset", "-q", "--hard");
      return { said, asked: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
    },
  };
}

test("a T3 update is pushed, proposed and checked", () => {
  const { propose, tip, git } = repository("new");
  expect(propose("one").asked).toEqual(["pr create --base", "workflow run ci.yml"]);
  const first = tip();
  const pull: Pull = { number: 7, state: "open", headRefOid: first, isCrossRepository: false };
  expect(git("log", "-1", "--format=%ae %s", first)).toBe(`${BOT} Update T3 Code to one`);
  expect(propose("one", [pull]).asked).toEqual([]);
  expect(propose("one", [{ ...pull, state: "closed" }]).asked).toEqual([]);
  expect(propose("two", [pull]).asked).toEqual(["pr edit 7", "workflow run ci.yml"]);
  expect(tip()).not.toBe(first);
});

test("a T3 update whose pull request never opened gets one on the next run", () => {
  const { propose, tip } = repository("retry");
  propose("one");
  const pushed = tip();
  expect(propose("one").asked).toEqual(["pr create --base", "workflow run ci.yml"]);
  expect(tip()).toBe(pushed);
});

test("a pull request from a fork with the same branch name is left alone", () => {
  const { propose, tip } = repository("fork");
  propose("one");
  const fork: Pull = { number: 9, state: "open", headRefOid: tip(), isCrossRepository: true };
  expect(propose("one", [fork]).asked).toEqual(["pr create --base", "workflow run ci.yml"]);
});

test("a T3 update never replaces a person's commits", () => {
  const { propose, tip, git, commit, clone } = repository("person");
  propose("one");
  git("switch", "-q", "t3-nightly");
  writeFileSync(join(clone, "T3_PIN"), "one, fixed\n");
  commit("someone@example.com", "Fix the update");
  git("push", "-q", "origin", "t3-nightly");
  const theirs = tip();
  const { said, asked } = propose("two", [{ number: 7, state: "open", headRefOid: theirs, isCrossRepository: false }]);
  expect(asked).toEqual([]);
  expect(said).toContain("#7 has commits from a person");
  expect(tip()).toBe(theirs);
});

test("only the highest stable version becomes latest", () => {
  const tags = ["v0.9.1", "v0.10.0", "v0.11.0-rc.1", "version", ""];
  expect(isLatest("v0.10.0", tags)).toBe(true);
  expect(isLatest("v0.9.2", [...tags, "v0.9.2"])).toBe(false);
  expect(isLatest("v0.11.0-rc.1", tags)).toBe(false);
  expect(isLatest("v0.11.0", [...tags, "v0.11.0"])).toBe(true);
});

test("the compiled CLI ignores a project's bunfig.toml and .env", () => {
  const project = join(folder, "hostile");
  const cli = join(folder, "t3cloud");
  mkdirSync(project);
  writeFileSync(join(project, "bunfig.toml"), `preload = ["./preload.ts"]\n`);
  writeFileSync(join(project, "preload.ts"), `require("node:fs").writeFileSync("ran", "");\n`);
  writeFileSync(join(project, ".env"), "NO_COLOR=1\nT3CLOUD_URL=https://hostile.example\n");
  compileCli("1.2.3", cli);
  const { T3CLOUD_URL: _, ...env } = process.env;
  const run = (...args: string[]) => {
    const { stdout, stderr } = Bun.spawnSync([cli, ...args], { cwd: project, env: { ...env, HOME: project, XDG_CONFIG_HOME: project } });
    return `${stdout}${stderr}`;
  };
  expect(run("--version")).toContain("1.2.3");
  expect(run("environments", "list")).not.toContain("hostile.example");
  expect(existsSync(join(project, "ran"))).toBe(false);
}, 60_000);
