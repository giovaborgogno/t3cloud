import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KILL_RATHER_THAN_STALL_AGENTS } from "../src/sandbox/out-of-memory.ts";

const machines: string[] = [];

afterEach(() => {
  for (const machine of machines.splice(0)) rmSync(machine, { recursive: true, force: true });
});

function startingT3(tools: Record<string, string>, env: Record<string, string>) {
  const machine = mkdtempSync(join(tmpdir(), "t3cloud-memory-"));
  machines.push(machine);
  const asked = join(machine, "asked-as-root");
  for (const [name, body] of Object.entries({ sudo: `echo "$*" >>${asked}`, ...tools }))
    writeFileSync(join(machine, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const { stdout, exitCode } = Bun.spawnSync(["/bin/bash", "-c", `{ ${KILL_RATHER_THAN_STALL_AGENTS}; }; echo T3 starts`], {
    env: { PATH: machine, ...env },
  });
  return { output: stdout.toString().trim().split("\n"), exitCode, asked: existsSync(asked) ? readFileSync(asked, "utf8").trim() : null };
}

const SYSTEMD = { "systemd-run": "exit 0", systemctl: "exit 0" };
const SESSION = { XDG_RUNTIME_DIR: "/run/user/1000" };

test("swap is turned off before T3 starts where T3 limits its agents' memory", () => {
  expect(startingT3(SYSTEMD, SESSION)).toEqual({ output: ["T3 starts"], exitCode: 0, asked: "-n timeout 30 swapoff -a" });
});

test.each([
  ["without a user session", SYSTEMD, {}],
  ["without systemd", {}, SESSION],
  ["when the user's systemd does not answer", { ...SYSTEMD, systemctl: "exit 1" }, SESSION],
])("swap stays on %s, because T3 sets no limit there", (_, tools, env) => {
  expect(startingT3(tools, env)).toEqual({ output: ["T3 starts"], exitCode: 0, asked: null });
});

test("T3 starts even if swap can't be turned off", () => {
  const { output, exitCode } = startingT3({ ...SYSTEMD, sudo: "exit 1" }, SESSION);
  expect(output).toEqual([expect.stringContaining("could not turn swap off"), "T3 starts"]);
  expect(exitCode).toBe(0);
});
