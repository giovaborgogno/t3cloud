import { expect, test } from "bun:test";
import { type BuildSummary, EnvironmentSummary } from "@t3cloud/contract";
import * as Schema from "effect/Schema";
import { agents, isDefaultEnvironment, isFirstEnvironment, setupStage } from "../src/lib/onboarding.ts";

const first: typeof EnvironmentSummary.Type = {
  id: "env", name: "default", isDefault: true, threads: 0, awake: 0, repositories: [], sandboxProvider: null, build: null, createdAt: new Date().toISOString(),
};
const build = (status: typeof BuildSummary.Type.status): typeof BuildSummary.Type => ({
  id: "build", number: 1, status, createdAt: first.createdAt, finishedAt: null, error: null,
});
const env = { providers: agents, build: build("ready") };
const fresh = { enabled: true, connected: [] };
const linked = { enabled: true, connected: ["claudeAgent"] } as const;

test("environment lists from servers without isDefault still open and identify the starter by name", () => {
  const { isDefault: _, ...legacy } = first;
  const decoded = Schema.decodeUnknownSync(Schema.Array(EnvironmentSummary))([legacy]);
  expect(isFirstEnvironment(decoded)).toBe(true);
  expect(isDefaultEnvironment({ ...decoded[0], name: "other" })).toBe(false);
});

test("only an unused starter environment qualifies for automatic onboarding", () => {
  expect(isFirstEnvironment([first])).toBe(true);
  expect(isFirstEnvironment([])).toBe(false);
  expect(isFirstEnvironment([first, first])).toBe(false);
  expect(isFirstEnvironment([{ ...first, name: "personal" }])).toBe(true);
  expect(isFirstEnvironment([{ ...first, isDefault: false }])).toBe(false);
  expect(isFirstEnvironment([{ ...first, threads: 1 }])).toBe(false);
  expect(isFirstEnvironment([{ ...first, repositories: [{ id: "repo", url: "https://example.org", ref: null, folder: "repo" }] }])).toBe(false);
});

test("cloud setup takes precedence, agent sign-in can finish during the build", () => {
  expect(setupStage(false, env, linked, []).step).toBe("cloud");
  for (const status of ["queued", "running"] as const) {
    const pending = { ...env, build: build(status) };
    expect(setupStage(true, pending, fresh, []).step).toBe("agent");
    expect(setupStage(true, pending, linked, []).step).toBe("building");
  }
  expect(setupStage(true, env, linked, [])).toEqual({ step: "ready", provider: "claudeAgent", personal: true });
});

test("a missing, failed or canceled build has an explicit recovery action", () => {
  for (const value of [null, build("failed"), build("canceled")]) {
    expect(setupStage(true, { ...env, build: value }, linked, []).step).toBe("retry");
  }
});

test("only credentials for enabled agents count, including manual keys on shared deployments", () => {
  const codex = { ...env, providers: ["codex"] as const };
  const shared = { enabled: false, connected: [] };
  expect(setupStage(true, codex, linked, [{ name: "ANTHROPIC_API_KEY" }])).toEqual({ step: "agent", available: ["codex"] });
  expect(setupStage(true, env, shared, [{ name: "GITHUB_TOKEN" }]).step).toBe("agent");
  expect(setupStage(true, env, shared, [{ name: "OPENAI_API_KEY" }])).toEqual({ step: "ready", provider: "codex", personal: false });
  for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]) {
    expect(setupStage(true, env, shared, [{ name }])).toEqual({ step: "ready", provider: "claudeAgent", personal: false });
  }
});

test("GitHub is optional after agent setup, including while the first build runs", () => {
  const offer = { login: null, skipped: false };
  const pending = { ...env, build: build("running") };
  expect(setupStage(true, env, fresh, [], offer).step).toBe("agent");
  expect(setupStage(true, pending, linked, [], offer).step).toBe("github");
  expect(setupStage(true, pending, linked, [], { ...offer, skipped: true }).step).toBe("building");
  expect(setupStage(true, env, linked, [], { ...offer, login: "octo" }).step).toBe("ready");
  expect(setupStage(true, env, linked, [{ name: "GITHUB_TOKEN" }], offer).step).toBe("ready");
  expect(setupStage(true, { ...env, build: build("failed") }, linked, [], { ...offer, skipped: true }).step).toBe("retry");
});
