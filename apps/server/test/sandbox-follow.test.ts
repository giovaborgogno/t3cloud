import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { followJob, jobState, killJob, startJob, STILL_RUNNING } from "../src/sandbox/sdk/follow.ts";

describe("following a long command", () => {
  const folder = mkdtempSync(join(tmpdir(), "t3cloud-follow-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  let next = 0;
  const job = () => join(folder, String(++next));
  const sh = (script: string, stdin = "") => {
    const { exitCode, stdout, stderr } = Bun.spawnSync(["bash", "-c", script], { stdin: Buffer.from(stdin) });
    return { exitCode, stdout: String(stdout), stderr: String(stderr) };
  };
  const begin = (dir: string, command: string) => expect(sh(startJob(dir), command).exitCode).toBe(0);
  const none = { stdout: 0, stderr: 0 };

  test("all the output, each stream apart, and the exit code arrive in one call", () => {
    const dir = job();
    begin(dir, "seq 1 50000; echo oops >&2; exit 3");
    const { exitCode, stdout, stderr } = sh(followJob(dir, none, 20_000));
    expect(exitCode).toBe(3);
    expect(stdout.split("\n")).toHaveLength(50_001);
    expect(stderr).toBe("oops\n");
    expect(existsSync(dir)).toBe(false);
  });

  test("a call that ends first leaves the command running, and the next one goes on where it stopped", () => {
    const dir = job();
    begin(dir, "echo first; sleep 2.5; echo second");
    const before = sh(followJob(dir, none, 1_000));
    expect(before).toMatchObject({ exitCode: STILL_RUNNING, stdout: "first\n" });
    expect(sh(jobState(dir)).stdout.trim()).toBe("running");
    expect(sh(followJob(dir, { stdout: before.stdout.length, stderr: 0 }, 10_000))).toMatchObject({ exitCode: 0, stdout: "second\n" });
    expect(sh(jobState(dir)).stdout.trim()).toBe("gone");
  });

  test("a command that itself exits with the code for still running is told apart", () => {
    const dir = job();
    begin(dir, `exit ${STILL_RUNNING}`);
    expect(sh(followJob(dir, none, 10_000)).exitCode).toBe(STILL_RUNNING);
    expect(sh(jobState(dir)).stdout.trim()).toBe(String(STILL_RUNNING));
  });

  test("stopping a command stops what it started", () => {
    const dir = job();
    const marker = join(folder, "marker");
    begin(dir, `(sleep 1.5; touch ${marker}) & wait`);
    sh(followJob(dir, none, 1));
    sh(killJob(dir));
    Bun.sleepSync(1_800);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(dir)).toBe(false);
  });
});
