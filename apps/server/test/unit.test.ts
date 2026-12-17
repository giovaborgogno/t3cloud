import { describe, expect, test } from "bun:test";
import { operations, pathParams } from "@berth/contract";
import { allowOut, gitHosts } from "../src/core/network.ts";
import { threadIdFromPath } from "../src/core/fleet.ts";
import { projectIdFromPath } from "../src/core/projects.ts";
import { storableShell } from "../src/core/shell.ts";
import { modelProviders, safePath } from "../src/gateway/rpc.ts";
import { MasterKeyMissing, Vault } from "../src/vault/vault.ts";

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
    expect(hosts).not.toContain("registry.npmjs.org");
    expect(hosts).not.toContain("api.openai.com");
  });

  test("git hosts come from the URL", () => {
    expect(gitHosts(["https://git.example.org/x.git"])).toEqual(["git.example.org"]);
  });
});

describe("paths", () => {
  test("a thread id is read only from a thread workspace", () => {
    expect(threadIdFromPath("/berth/t/abc-1/workspace/repo/src")).toBe("abc-1");
    expect(threadIdFromPath("/berth/t/abc-1/workspace")).toBe("abc-1");
    expect(threadIdFromPath("/berth/t/abc-1/home")).toBeNull();
    expect(threadIdFromPath("/etc/passwd")).toBeNull();
  });

  test("project roots and unsafe paths", () => {
    expect(projectIdFromPath("/berth/p/p1")).toBe("p1");
    expect(projectIdFromPath("/berth/p/p1/x")).toBe("p1");
    expect(projectIdFromPath("/berth/px")).toBeNull();
    expect(safePath("/berth/t/a/workspace/../../b")).toBe(false);
    expect(safePath("relative")).toBe(false);
    expect(safePath("/a/./b")).toBe(false);
    expect(safePath("/a/b")).toBe(true);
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
  test("berth keeps no message, error or run content", () => {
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
    }) as Record<string, unknown>;
    expect(JSON.stringify(stored)).not.toContain("private");
    expect(stored.title).toBeUndefined();
    expect(stored.latestVisibleMessage).toBeNull();
    expect(stored.activeRunId).toBeNull();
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
