import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { placeFiles } from "../src/sandbox/commands.ts";
import { sandboxGate } from "../src/sandbox/gate.ts";
import { localSandboxes } from "../src/sandbox/local.ts";
import { LOCAL_ACCOUNT, SandboxCommandFailed, type SandboxProvider } from "../src/sandbox/provider.ts";

const base = mkdtempSync(join(tmpdir(), "t3cloud-place-"));
const local = sandboxGate({ local: localSandboxes({ base, binPath: "/usr/bin" }) });
const resources = { cpus: 1, memoryGb: 1, diskGb: 1 };
let ref: string;
let root: string;

beforeAll(async () => {
  ref = await local.create(LOCAL_ACCOUNT, { source: { kind: "template", name: "any" }, resources, metadata: {}, network: { allowOut: null } });
  root = local.root(LOCAL_ACCOUNT, ref);
});

afterAll(async () => {
  await local.kill(LOCAL_ACCOUNT, ref);
  rmSync(base, { recursive: true, force: true });
});

const watched = (inputChars: number) => {
  const commands: string[] = [];
  const written: string[] = [];
  const provider: SandboxProvider = {
    ...local,
    inputChars: () => inputChars,
    exec: (account, id, command, options) => {
      commands.push(command);
      return local.exec(account, id, command, options);
    },
    writeFile: (account, id, path, content) => {
      written.push(path);
      return local.writeFile(account, id, path, content);
    },
  };
  return { provider, commands, written };
};

const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
const secret = `it's "quoted" $HOME \\ ñ 日本\n\nlast line without an end`;

for (const [name, inputChars, trips] of [["one trip", 60_000, 1], ["several trips when the provider takes no input", 0, 2]] as const)
  test(`files arrive whole, with their modes, in ${name}`, async () => {
    const { provider, commands, written } = watched(inputChars);
    const dir = join(root, `it's here ${inputChars}`);
    await placeFiles(provider, LOCAL_ACCOUNT, ref, "place", {
      folders: [dir],
      files: [
        { path: `${dir}/secret`, content: secret, mode: 0o600 },
        { path: `${dir}/empty`, content: "", mode: 0o600 },
        { path: `${dir}/run`, content: "#!/bin/sh\necho ran\n", mode: 0o700 },
      ],
      then: `if [ -e "$HOME/none" ]; then exit 1; fi; ./"${dir.slice(root.length + 1)}"/run > ran`,
    });
    expect(readFileSync(`${dir}/secret`, "utf8")).toBe(secret);
    expect(readFileSync(`${dir}/empty`, "utf8")).toBe("");
    expect([dir, `${dir}/secret`, `${dir}/run`].map(mode)).toEqual(["700", "600", "700"]);
    expect(readFileSync(join(root, "ran"), "utf8")).toBe("ran\n");
    expect(readdirSync(dir).sort()).toEqual(["empty", "run", "secret"]);
    expect(commands).toHaveLength(trips);
    expect(written).toHaveLength(inputChars ? 0 : 3);
    expect(commands.join()).not.toContain("quoted");
    expect(commands.join()).not.toContain(Buffer.from(secret).toString("base64"));
  });

test("files too large for one trip are written one by one", async () => {
  const { provider, written } = watched(60_000);
  const content = "0123456789".repeat(10_000);
  await placeFiles(provider, LOCAL_ACCOUNT, ref, "place", { files: [{ path: join(root, "large"), content, mode: 0o600 }] });
  expect(readFileSync(join(root, "large"), "utf8")).toBe(content);
  expect(written).toEqual([join(root, "large.next")]);
});

test("a failure says so and leaves the old file", async () => {
  const { provider } = watched(60_000);
  const place = (content: string, folder: string) =>
    placeFiles(provider, LOCAL_ACCOUNT, ref, "place", { folders: [folder], files: [{ path: join(root, "kept"), content, mode: 0o600 }] });
  await place("old", join(root, "fine"));
  await expect(place("new", "/dev/null/no")).rejects.toBeInstanceOf(SandboxCommandFailed);
  expect(readFileSync(join(root, "kept"), "utf8")).toBe("old");
  expect(existsSync(join(root, "kept.next"))).toBe(false);
});
