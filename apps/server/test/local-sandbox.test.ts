import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RESOURCES } from "@t3cloud/contract";
import { sandboxGate } from "../src/sandbox/gate.ts";
import { localSandboxes } from "../src/sandbox/local.ts";
import { LOCAL_ACCOUNT as account } from "../src/sandbox/provider.ts";

const folder = mkdtempSync(join(tmpdir(), "t3cloud-local-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a local sandbox behind a symlink has the path git reports, and ignores the machine's git config", async () => {
  mkdirSync(join(folder, "real"));
  symlinkSync(join(folder, "real"), join(folder, "link"));
  const provider = sandboxGate({ local: localSandboxes({ base: join(folder, "link"), binPath: "/usr/bin" }) });
  const ref = await provider.create(account, { source: { kind: "template", name: "t" }, resources: DEFAULT_RESOURCES, metadata: {}, network: { allowOut: null } });
  const root = provider.root(account, ref);
  const { stdout } = await provider.exec(account, ref, "git init -q code && git -C code rev-parse --show-toplevel && git config --list --show-scope | grep -c ^system || true");
  expect(stdout.trim()).toBe(`${root}/code\n0`);
  expect(root.startsWith(realpathSync(join(folder, "real")))).toBe(true);
  await provider.kill(account, ref);
});
