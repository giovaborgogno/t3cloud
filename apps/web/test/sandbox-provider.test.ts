import { expect, test } from "bun:test";
import { SANDBOX_PROVIDERS, type SandboxProviderId } from "@t3cloud/contract";
import { check, createInput, emptyDraft, moveDraft, updateInput } from "../src/lib/draft.ts";
import { keyInput, type Provider } from "../src/lib/sandbox-provider.ts";

const listed = (id: SandboxProviderId): Provider => {
  const { limits, startsAt: _, ...info } = SANDBOX_PROVIDERS[id];
  return { ...info, id, largest: limits, limits: null, configured: false, active: false };
};

test("a key is only sent once every field its provider needs is filled", () => {
  expect(keyInput(listed("e2b"), { apiKey: "short" })).toBeNull();
  expect(keyInput(listed("e2b"), { apiKey: "  e2b_long_enough " })).toEqual({ provider: "e2b", apiKey: "e2b_long_enough" });
  expect(keyInput(listed("vercel"), { apiKey: "vercel_token", teamId: "team" })).toBeNull();
  expect(keyInput(listed("vercel"), { apiKey: "vercel_token", teamId: "team", projectId: "prj" }))
    .toEqual({ provider: "vercel", apiKey: "vercel_token", teamId: "team", projectId: "prj" });
  expect(keyInput(listed("buddy"), { apiKey: "buddy_token", workspace: " acme " })).toMatchObject({ workspace: "acme" });
  expect(keyInput(listed("docker"), {})).toBeNull();
});

test("a new environment starts at a size its provider offers", () => {
  expect(emptyDraft(null, "upstash").resources).toEqual({ cpus: 4, memoryGb: 8, diskGb: 20 });
  expect(emptyDraft(null).resources).toEqual({ cpus: 4, memoryGb: 8, diskGb: 10 });
});

test("an environment that moves to another provider takes a size offered there, and keeps the rest", () => {
  const offers = { e2b: { cpus: 8, memoryGb: 8, diskGb: 25 }, freestyle: null, upstash: null } as const;
  const offerOf = (chosen: SandboxProviderId | null) => {
    const provider = (chosen ?? "e2b") as keyof typeof offers;
    return { provider, limits: offers[provider] };
  };
  const untouched = { ...emptyDraft(offers.e2b, "e2b"), name: "app", setupScript: "make" };
  expect(untouched.resources).toEqual({ cpus: 4, memoryGb: 8, diskGb: 25 });
  const moved = moveDraft(untouched, "freestyle", offerOf);
  expect(moved).toEqual({ ...untouched, sandboxProvider: "freestyle", resources: { cpus: 4, memoryGb: 8, diskGb: 32 } });
  expect(moveDraft(moved, null, offerOf)).toEqual(untouched);

  const larger = { ...untouched, resources: { cpus: 8, memoryGb: 8, diskGb: 10 } };
  expect(moveDraft(larger, "upstash", offerOf).resources).toEqual({ cpus: 8, memoryGb: 16, diskGb: 30 });

  expect(check(moved).count).toBe(0);
  expect(createInput(moved).sandboxProvider).toBe("freestyle");
  expect(updateInput("env", untouched).sandboxProvider).toBeNull();
});
