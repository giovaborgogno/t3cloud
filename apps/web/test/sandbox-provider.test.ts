import { expect, test } from "bun:test";
import { SANDBOX_PROVIDER_IDS, SANDBOX_PROVIDERS, type SandboxProviderId } from "@t3cloud/contract";
import { emptyDraft } from "../src/lib/draft.ts";
import { keyInput, warningsFor, type Provider } from "../src/lib/sandbox-provider.ts";

const listed = (id: SandboxProviderId): Provider => {
  const { limits, startsAt: _, ...info } = SANDBOX_PROVIDERS[id];
  return { ...info, id, largest: limits, configured: false, active: false };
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

test("the picker warns about public URLs, open networks and untested providers", () => {
  for (const id of SANDBOX_PROVIDER_IDS) {
    const text = warningsFor(listed(id)).join("\n");
    const { preview, network, tested } = SANDBOX_PROVIDERS[id];
    expect(text.includes("URLs are public")).toBe(preview === "public");
    expect(text.includes("cannot limit which hosts")).toBe(network === "open");
    expect(text.includes("Experimental")).toBe(!tested);
  }
});

test("a new environment starts at a size its provider offers", () => {
  expect(emptyDraft(null, "upstash").resources).toEqual({ cpus: 4, memoryGb: 8, diskGb: 20 });
  expect(emptyDraft(null).resources).toEqual({ cpus: 4, memoryGb: 8, diskGb: 10 });
});
