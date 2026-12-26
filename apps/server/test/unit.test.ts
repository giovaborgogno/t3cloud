import { describe, expect, test } from "bun:test";
import { operations, pathParams } from "@t3cloud/contract";
import { allowOut, gitHosts } from "../src/core/network.ts";
import { Outbound, isPublicAddress, secureUrl } from "../src/core/outbound.ts";
import { allChecked, cloneCommand, Fleet, maskSecrets, repositoryHosts, threadIdFromPath } from "../src/core/fleet.ts";
import { parseArgs, printable } from "../../cli/src/args.ts";
import { askSandbox } from "../src/sandbox/upstream.ts";
import { folderFromUrl, isLoopback } from "@t3cloud/contract";
import { imageName } from "../src/sandbox/image.ts";
import { limitFrom } from "../src/sandbox/sdk/e2b.ts";
import { cpuChoices, diskChoices, initialResources, memoryChoices, sizeProblem } from "@t3cloud/contract";
import { projectIdFromPath } from "../src/core/projects.ts";
import { ShellHub, storableShell, waitsForBackgroundWork, waitsForPerson } from "../src/core/shell.ts";
import { modelProviders, normalizedPath, safePath } from "../src/gateway/rpc.ts";
import type { Services } from "../src/core/services.ts";
import { createT3Cloud, listenAddress } from "../src/server.ts";
import { readConfig } from "../src/config.ts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { patchSettings, readSparseSettings, sandboxSettings } from "../src/core/t3settings.ts";
import { descriptor } from "../src/gateway/descriptor.ts";
import { forT3Cloud } from "../src/gateway/providers.ts";
import { describeChange } from "../src/mcp/changes.ts";
import { MasterKeyMissing, Vault } from "../src/vault/vault.ts";
import { notesOf } from "../../../scripts/release-notes.ts";
import { shards, testFiles } from "../../../scripts/test.ts";

describe("vault", () => {
  const vault = new Vault("a-master-key-that-is-at-least-32-chars");

  test("refuses a missing or short master key", () => {
    expect(() => new Vault(undefined)).toThrow(MasterKeyMissing);
    expect(() => new Vault("short")).toThrow(MasterKeyMissing);
  });

  test("an organization key wraps and unwraps only for its organization and master", () => {
    const { key, wrapped } = vault.newOrganizationKey("org-a");
    expect(vault.unwrap(wrapped, "org-a").equals(key)).toBe(true);
    expect(() => vault.unwrap(wrapped, "org-b")).toThrow();
    expect(() => new Vault("another-master-key-that-is-long-enough").unwrap(wrapped, "org-a")).toThrow();
  });

  test("sealed values are bound to their purpose and never repeat", () => {
    const cipher = vault.cipher(vault.newOrganizationKey("org-a").key, "org-a");
    const first = cipher.seal("secret", "credential:A");
    expect(first).not.toBe(cipher.seal("secret", "credential:A"));
    expect(first).not.toContain("secret");
    expect(cipher.open(first, "credential:A")).toBe("secret");
    expect(() => cipher.open(first, "credential:B")).toThrow();
    const tampered = `${first.slice(0, -4)}AAAA`;
    expect(() => cipher.open(tampered, "credential:A")).toThrow();
  });
});

describe("network", () => {
  test("full access needs no allowlist", () => {
    expect(allowOut({ mode: "full", hosts: [], packageManagers: true }, ["codex"], [])).toBeNull();
  });

  test("limited access allows the hosts, package managers, providers and git hosts it needs", () => {
    const hosts = allowOut(
      { mode: "limited", hosts: ["api.example.com"], packageManagers: false },
      ["claudeAgent"],
      ["https://gitlab.com/a/b.git", "https://github.com/c/d.git"],
    )!;
    expect(hosts).toContain("api.example.com");
    expect(hosts).toContain("api.anthropic.com");
    expect(hosts).toContain("gitlab.com");
    expect(hosts).toContain("codeload.github.com");
    expect(hosts).toContain("api.github.com");
    expect(hosts).not.toContain("registry.npmjs.org");
    expect(hosts).not.toContain("api.openai.com");
  });

  test("an environment with an allowlist reaches the server that relays its model requests", () => {
    const fleet = new Fleet({ config: { publicUrl: "https://t3cloud.example.com" } } as unknown as Services, new ShellHub());
    const network = fleet["networkFor"]({
      name: "app", setupScript: "", network: { mode: "limited", hosts: [], packageManagers: false }, providers: { enabled: [] }, repositories: [], variables: [],
    });
    expect(network.allowOut).toEqual(["t3cloud.example.com"]);
  });

  test("git hosts come from the URL", () => {
    expect(gitHosts(["https://git.example.org/x.git"])).toEqual(["git.example.org"]);
  });
});

describe("addresses t3cloud calls for a user", () => {
  test("only public ones, whatever they are written as", () => {
    for (const address of ["8.8.8.8", "2606:4700::1111"]) expect(isPublicAddress(address)).toBe(true);
    for (const address of ["10.1.2.3", "172.20.0.1", "192.168.1.1", "100.64.0.1", "169.254.169.254", "127.0.0.1", "0.0.0.0", "::1", "::",
      "fd12::1", "fe80::1", "::ffff:10.0.0.1", "2002:a00:1::1", "64:ff9b::a00:1", "postgres.railway.internal"]) expect(isPublicAddress(address)).toBe(false);
  });

  test("HTTPS, and HTTP only to this machine when sandboxes run on it", () => {
    const reaches = (url: string, local: boolean) => new Outbound(local).reaches(secureUrl(url)!);
    expect(secureUrl("http://mcp.example.com/mcp")).toBeNull();
    expect(secureUrl("https://user:pass@mcp.example.com/mcp")).toBeNull();
    expect(reaches("https://mcp.example.com/mcp", false)).toBe(true);
    for (const url of ["http://localhost:3000/mcp", "https://localhost/mcp", "https://10.0.0.5/mcp", "https://[::1]/mcp", "https://2130706433/"]) {
      expect(reaches(url, false)).toBe(false);
      expect(reaches(url, true)).toBe(true);
    }
  });

  test("a public name that points inside is refused", async () => {
    const outbound = new Outbound(false);
    expect(await outbound.request("https://localhost.localdomain./").then(() => "reached", () => "refused")).toBe("refused");
    expect(await outbound.request("https://127.0.0.1/").then(() => "reached", () => "refused")).toBe("refused");
  });
});

describe("paths", () => {
  test("a thread id is read only from a thread workspace", () => {
    expect(threadIdFromPath("/t3cloud/t/abc-1/workspace/repo/src")).toBe("abc-1");
    expect(threadIdFromPath("/t3cloud/t/abc-1/workspace")).toBe("abc-1");
    expect(threadIdFromPath("/t3cloud/t/abc-1/home")).toBeNull();
    expect(threadIdFromPath("/etc/passwd")).toBeNull();
  });

  test("project roots and unsafe paths", () => {
    expect(projectIdFromPath("/t3cloud/p/p1")).toBe("p1");
    expect(projectIdFromPath("/t3cloud/p/p1/x")).toBe("p1");
    expect(projectIdFromPath("/t3cloud/px")).toBeNull();
    expect(safePath("/t3cloud/t/a/workspace/../../b")).toBe(false);
    expect(safePath("relative")).toBe(false);
    expect(safePath("/a/./b")).toBe(false);
    expect(safePath("/a/b")).toBe(true);
  });
});

describe("sandbox size", () => {
  test("a new environment starts with 4 vCPUs, 16 GB and 30 GB of disk, or the nearest the account allows", () => {
    expect(initialResources(null)).toEqual({ cpus: 4, memoryGb: 8, diskGb: 10 });
    expect(initialResources({ cpus: 16, memoryGb: 32, diskGb: 50 })).toEqual({ cpus: 4, memoryGb: 16, diskGb: 30 });
    expect(initialResources({ cpus: 8, memoryGb: 8, diskGb: 25 })).toEqual({ cpus: 4, memoryGb: 8, diskGb: 25 });
    expect(initialResources({ cpus: 1, memoryGb: 8, diskGb: 10 })).toEqual({ cpus: 1, memoryGb: 4, diskGb: 10 });
    expect(initialResources({ cpus: 2, memoryGb: 4, diskGb: 5 })).toEqual({ cpus: 2, memoryGb: 4, diskGb: 5 });
  });


  test("each size and recipe gets its own E2B template", () => {
    const small = imageName("t3cloud-t3-0-1-16", { cpus: 2, memoryGb: 4, diskGb: 10 });
    const large = imageName("t3cloud-t3-0-1-16", { cpus: 8, memoryGb: 8, diskGb: 25 });
    expect(small).not.toBe(large);
    expect(small).not.toBe("t3cloud-t3-0-1-16");
    expect(large).toMatch(/^t3cloud-t3-0-1-16-.*8cpu-8gb-25gbdisk$/);
  });

  test("the size choices follow the E2B team's limits, and memory follows the vCPUs", () => {
    const hobby = { cpus: 8, memoryGb: 8, diskGb: 25 };
    expect(cpuChoices(hobby)).toEqual([1, 2, 4, 8]);
    expect(memoryChoices(hobby, 1)).toEqual([1, 2, 4]);
    expect(memoryChoices(hobby, 8)).toEqual([4, 8]);
    expect(diskChoices(hobby)).toEqual([5, 10, 20, 25]);
    const raised = { cpus: 16, memoryGb: 32, diskGb: 50 };
    expect(cpuChoices(raised)).toEqual([1, 2, 4, 8, 16]);
    expect(memoryChoices(raised, 16)).toEqual([8, 16, 32]);
    expect(diskChoices(raised)).toEqual([5, 10, 20, 25, 30, 50]);
    expect(sizeProblem(hobby, { cpus: 2, memoryGb: 4, diskGb: 10 })).toBeNull();
    expect(sizeProblem(hobby, { cpus: 8, memoryGb: 16, diskGb: 10 })).toContain("16 GB");
    expect(sizeProblem(hobby, { cpus: 3, memoryGb: 4, diskGb: 10 })).toContain("3 vCPUs");
    expect(sizeProblem(hobby, { cpus: 2, memoryGb: 4, diskGb: 50 })).toContain("50 GB");
  });

  test("E2B's refusals carry the team's limits", () => {
    expect(limitFrom("400: CPU count can't be higher than 8 (if you need to increase this limit, please contact support)", /CPU count can't be higher than (\d+)/)).toBe(8);
    expect(limitFrom("400: Memory can't be higher than 8192 MiB (if you need", /Memory can't be higher than (\d+) MiB/)).toBe(8192);
    expect(limitFrom("400: Minimum free disk can't be higher than 25600 MiB (if", /free disk can't be higher than (\d+) MiB/)).toBe(25600);
    expect(limitFrom("something else", /CPU count can't be higher than (\d+)/)).toBeNull();
  });
});

describe("from the review", () => {
  test("build logs never show a secret", () => {
    expect(maskSecrets("token=abcd1234 and abcd1234!", ["abcd1234"])).toBe("token=•••••• and ••••••!");
    expect(maskSecrets("short ab stays", ["ab"])).toBe("short ab stays");
    expect(maskSecrets("longer-secret", ["longer", "longer-secret"])).toBe("••••••");
  });

  test("a GITHUB_TOKEN credential answers for GitHub and the HTTPS hosts of the repositories", () => {
    expect(repositoryHosts([])).toEqual(["github.com"]);
    expect(repositoryHosts(["https://GHE.example.com/team/app.git", "https://git.example.org:8443/x/y", "https://github.com/octo/demo"]))
      .toEqual(["github.com", "ghe.example.com", "git.example.org:8443"]);
    expect(repositoryHosts(["git@ghe.example.com:team/app.git", "http://plain.example.com/x/y", "https://user:pw@mirror.example.com/x"]))
      .toEqual(["github.com", "mirror.example.com"]);
  });

  test("a repository ref can be a branch, a tag or a commit", () => {
    expect(cloneCommand("https://github.com/o/r.git", null, "/w/r")).toBe("git clone -q 'https://github.com/o/r.git' '/w/r'");
    expect(cloneCommand("https://github.com/o/r.git", "main", "/w/r")).toBe("git clone -q --branch 'main' 'https://github.com/o/r.git' '/w/r'");
    expect(cloneCommand("https://github.com/o/r.git", "3f2c9a1", "/w/r"))
      .toBe("git clone -q 'https://github.com/o/r.git' '/w/r' && git -C '/w/r' checkout -q '3f2c9a1'");
  });

  test("CLI switches never take the next argument as their value", () => {
    expect(parseArgs(["builds", "logs", "--follow", "b1"])).toEqual({ positionals: ["builds", "logs", "b1"], flags: { follow: true } });
    expect(parseArgs(["environments", "get", "--json", "default", "--org", "o1"]))
      .toEqual({ positionals: ["environments", "get", "default"], flags: { json: true, org: "o1" } });
  });

  test("a build waits until T3 Code has looked at every agent it offers", () => {
    const codex = { instanceId: "codex", installed: true, status: "error" };
    expect(allChecked([], ["codex"])).toBe(false);
    expect(allChecked([{ instanceId: "codex", installed: false, status: "warning" }], ["codex"])).toBe(false);
    expect(allChecked([codex], ["codex", "claudeAgent"])).toBe(false);
    expect(allChecked([codex, { instanceId: "claudeAgent", installed: false, status: "error" }], ["codex", "claudeAgent"])).toBe(true);
  });

  test("a sandbox cannot send the server to another address", async () => {
    let inside = 0;
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/inside") inside++;
      return pathname.startsWith("/to-") ? new Response(null, { status: Number(pathname.slice(4)), headers: { location: "/inside" } }) : new Response("ok", { status: pathname === "/same" ? 304 : 200 });
    } });
    const at = (path: string) => askSandbox(`http://127.0.0.1:${server.port}${path}`);
    for (const status of [301, 302, 303, 307, 308]) await expect(at(`/to-${status}`)).rejects.toThrow(/redirect/);
    expect(inside).toBe(0);
    expect((await at("/same")).status).toBe(304);
    expect((await at("/file")).status).toBe(200);
    await server.stop(true);
  });

  test("a development server only answers this machine", () => {
    const at = (env: Record<string, string>) => listenAddress(readConfig(env));
    expect(at({ T3CLOUD_DEV_LOGIN: "1" })).toBe("127.0.0.1");
    expect(at({ T3CLOUD_SANDBOX: "local" })).toBe("127.0.0.1");
    expect(at({})).toBe("0.0.0.0");
  });

  test("the client's address comes from the proxy only where one is known", () => {
    expect(readConfig({}).clientIpHeader).toBeNull();
    expect(readConfig({ RAILWAY_ENVIRONMENT_ID: "one" }).clientIpHeader).toBe("x-real-ip");
    expect(readConfig({ RAILWAY_ENVIRONMENT_ID: "one", T3CLOUD_CLIENT_IP_HEADER: "cf-connecting-ip" }).clientIpHeader).toBe("cf-connecting-ip");
  });

  test("a build log cannot control the terminal that prints it", () => {
    expect(printable("\x1b[31mred\x1b[0m\tkept\nline\x1b]0;title\x07\r\x9b2J")).toBe("red\tkept\nline");
  });

  test("a repository's default folder is its name", () => {
    expect(folderFromUrl("https://github.com/o/repo-name/")).toBe("repo-name");
    expect(folderFromUrl("https://github.com/o/app.git/")).toBe("app");
    expect(folderFromUrl("https://github.com/o/" + "x".repeat(80))).toHaveLength(64);
  });

  test("paths are normalized before they are remembered", () => {
    expect(normalizedPath("/t3cloud//t///x/")).toBe("/t3cloud/t/x");
    expect(normalizedPath("/")).toBe("/");
  });

  test("local sandboxes refuse to start on a public URL", async () => {
    expect(isLoopback("http://localhost:8787")).toBe(true);
    expect(isLoopback("http://127.0.0.1:1")).toBe(true);
    expect(isLoopback("https://t3cloud.example.com")).toBe(false);
    const config = readConfig({
      T3CLOUD_URL: "https://t3cloud.example.com",
      T3CLOUD_SANDBOX: "local",
      T3CLOUD_MASTER_KEY: "test-master-key-that-is-long-enough-0123456789",
    });
    await expect(createT3Cloud(config)).rejects.toThrow(/localhost/);
  });

  test("development email sign-in refuses to start on a public URL", async () => {
    const config = readConfig({
      T3CLOUD_URL: "https://t3cloud.example.com",
      T3CLOUD_DEV_LOGIN: "1",
      T3CLOUD_MASTER_KEY: "test-master-key-that-is-long-enough-0123456789",
    });
    await expect(createT3Cloud(config)).rejects.toThrow(/T3CLOUD_DEV_LOGIN=1.*localhost/);
  });

  test("password sign-in refuses to start without a closed allowlist", async () => {
    const env = {
      T3CLOUD_URL: "https://t3cloud.example.com",
      T3CLOUD_PASSWORD_LOGIN: "1",
      T3CLOUD_MASTER_KEY: "test-master-key-that-is-long-enough-0123456789",
    };
    await expect(createT3Cloud(readConfig(env))).rejects.toThrow(/T3CLOUD_ALLOWED_EMAILS/);
    await expect(createT3Cloud(readConfig({ ...env, T3CLOUD_ALLOWED_EMAILS: "owner@example.com", T3CLOUD_SIGNUP: "open" })))
      .rejects.toThrow(/T3CLOUD_SIGNUP=closed/);
  });
});

describe("providers", () => {
  test("every model selection in a payload is found, however deep", () => {
    const found = modelProviders({
      modelSelection: { instanceId: "codex", model: "a" },
      command: { nested: [{ modelSelection: { instanceId: "claudeAgent", model: "b" } }] },
      other: { modelSelection: null },
    });
    expect([...found].sort()).toEqual(["claudeAgent", "codex"]);
  });
});

describe("thread shells", () => {
  test("t3cloud keeps no message, error or run content", () => {
    const stored = storableShell({
      id: "t",
      projectId: "p",
      title: "secret title",
      latestVisibleMessage: { text: "private" },
      pendingRuntimeRequest: { prompt: "private" },
      activeRunId: "run",
      goal: "private goal",
      tags: ["x"],
      createdAt: "2026-01-01T00:00:00.000Z",
    }, true) as Record<string, unknown>;
    expect(JSON.stringify(stored)).not.toContain("private");
    expect(stored.title).toBeUndefined();
    expect(stored.latestVisibleMessage).toBeNull();
    expect(stored.activeRunId).toBeNull();
  });

  test("a thread waits for the person only when nothing else goes on and the answer stays in its sandbox", () => {
    const asks = (request: object, rest: object = {}) =>
      waitsForPerson({ pendingRuntimeRequest: { id: "r", kind: "user_input", createdAt: "2026-01-01T00:00:00.000Z", blocking: true, ...request }, ...rest });
    expect(asks({})).toBe(true);
    expect(asks({ kind: "command" })).toBe(true);
    expect(asks({}, { runningSubagentCount: 1 })).toBe(false);
    expect(asks({ blocking: false })).toBe(false);
    expect(asks({ kind: "mcp-elicitation" })).toBe(false);
    expect(waitsForPerson({ pendingRuntimeRequest: null })).toBe(false);
  });

  test("a stored thread still asks for its answer where sleep keeps the agent, without the question", () => {
    const request = { id: "r", kind: "user_input", createdAt: "2026-01-01T00:00:00.000Z", blocking: true };
    const thread = { id: "t", activeRunId: "run", pendingRuntimeRequest: { ...request, prompt: "private" } };
    expect(storableShell(thread, true).pendingRuntimeRequest).toEqual(request as never);
    expect(storableShell(thread, false).pendingRuntimeRequest).toBeNull();
  });

  test("a thread waits for its subagents and the commands it said it awaits, not for a server left running", () => {
    const waits = (...pendingBackgroundTasks: object[]) => waitsForBackgroundWork({ pendingBackgroundTasks });
    expect(waits({ taskId: "1", kind: "subagent" })).toBe(true);
    expect(waits({ taskId: "1", kind: "background_task" })).toBe(true);
    expect(waits({ taskId: "1", kind: "command" }, { taskId: "2", kind: "command", awaited: true })).toBe(true);
    expect(waits({ taskId: "1", kind: "monitor", awaited: true })).toBe(true);
    expect(waits({ taskId: "1", kind: "command" }, { taskId: "2", kind: "monitor" })).toBe(false);
    expect(waits()).toBe(false);
    expect(waitsForBackgroundWork({})).toBe(false);
  });
});

describe("contract", () => {
  test("operation ids and routes are unique and well formed", () => {
    const ids = new Set<string>();
    const routes = new Set<string>();
    for (const op of operations) {
      expect(ids.has(op.id)).toBe(false);
      ids.add(op.id);
      const route = `${op.method} ${op.path.replace(/\{\w+\}/g, "{}")}`;
      expect(routes.has(route)).toBe(false);
      routes.add(route);
      expect(op.id).toMatch(/^[a-z][A-Za-z]*\.[a-z][A-Za-z]*$/);
      expect(op.summary.length).toBeGreaterThan(5);
      for (const arg of op.cli.args ?? []) expect(typeof arg).toBe("string");
      for (const param of pathParams(op.path)) expect(op.path).toContain(`{${param}}`);
    }
  });
});

describe("T3 Code settings", () => {
  test("a setting a newer T3 Code dropped does not take the rest with it", () => {
    const read = readSparseSettings({ branchNamePrefix: "gio", branchNamingMode: "retired", snoozeLimitedThreads: true });
    expect(read).toMatchObject({ branchNamePrefix: "gio", branchNamingMode: "static", snoozeLimitedThreads: true });
  });

  test("a sandbox gets its project's choice, and only models its environment offers", () => {
    const settings = patchSettings(DEFAULT_SERVER_SETTINGS, {
      branchNamePrefix: "everywhere",
      textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
      projectSettingsOverrides: { one: { branchNamePrefix: "here", pullRequestMergeMethod: null } },
    } as never);
    expect(sandboxSettings(settings, "one", ["claudeAgent"])).toMatchObject({
      branchNamePrefix: "here", pullRequestMergeMethod: null, textGenerationModelSelection: { instanceId: "claudeAgent" },
    });
    expect(sandboxSettings(settings, "two", ["codex"])).toMatchObject({
      branchNamePrefix: "everywhere", textGenerationModelSelection: { instanceId: "codex" },
    });
    expect(sandboxSettings(settings, "one", [])).not.toHaveProperty("providerInstances");
  });

  test("an agent without an account points to t3cloud, not to T3 Code's own settings", () => {
    const signedOut = {
      instanceId: "codex", displayName: "Codex", installed: true, status: "error", auth: { status: "unauthenticated" },
      message: "Sign in from Codex's provider settings", setup: { canAuthenticate: true, canInstall: true },
    };
    const shown = forT3Cloud(readConfig({ T3CLOUD_URL: "https://t3cloud.example" }), signedOut);
    expect(shown).toMatchObject({ status: "warning", message: "Codex has no account in t3cloud yet. Connect one at https://t3cloud.example/credentials." });
    expect(shown).not.toHaveProperty("setup");
    const ready = { ...signedOut, status: "ready", auth: { status: "authenticated" }, message: undefined };
    expect(forT3Cloud(readConfig({}), ready)).toMatchObject({ status: "ready", message: undefined });
  });

  test("t3cloud names a T3 release, so a nightly client does not ask to update it every day", () => {
    expect(descriptor(readConfig({})).serverVersion).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

test("an agent that moves an environment to another provider asks with the names of both", async () => {
  const update = operations.find(({ id }) => id === "environments.update")!;
  const asked = (before: string | null, after: string | null) => {
    const handlers = { "environments.get": async () => ({ name: "app", setupScript: "", sandboxProvider: before }) };
    return describeChange(handlers as never, {} as never, update, { id: "app", sandboxProvider: after });
  };
  expect(await asked(null, "daytona")).toBe("Change the environment app?\n\nSandbox provider: the default → Daytona");
  expect(await asked("upstash", null)).toBe("Change the environment app?\n\nSandbox provider: Upstash Box → the default");
  expect(await asked("e2b", "e2b")).toContain("Nothing in it changes");
});

test("release notes are the version's own section of the changelog", () => {
  const changelog = "# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2027-01-02\n\n### Added\n\n- Two\n\n## [0.1.0] - 2027-01-01\n\n- One\n\n[0.1.0]: https://example.com\n";
  expect(notesOf(changelog, "0.2.0")).toBe("### Added\n\n- Two");
  expect(notesOf(changelog, "0.1.0")).toBe("- One");
  expect(() => notesOf(changelog, "0.3.0")).toThrow("no notes for 0.3.0");
});

test("test runners share the files by how long they take, and none is left out", () => {
  expect(shards(["slow", "one", "two", "three"], { slow: 90_000, one: 30_000, two: 30_000, three: 30_000 }, 2)).toEqual([["slow"], ["one", "three", "two"]]);
  expect(shards(["known", "new"], { known: 1 }, 1)).toEqual([["new", "known"]]);
  const files = testFiles();
  expect(files).toContain("apps/server/test/unit.test.ts");
  expect(shards(files, {}, 8).flat().sort()).toEqual(files);
});
