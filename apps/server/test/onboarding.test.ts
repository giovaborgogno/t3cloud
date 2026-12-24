import { expect, test } from "bun:test";
import { accountGet, accountSetSandboxKey, buildsList, environmentsGet, environmentsList } from "@t3cloud/contract";
import { startHarness } from "./harness.ts";

test("the first valid key starts a pending environment once, including upgrades from a missing-key failure", async () => {
  const harness = await startHarness({ T3CLOUD_SANDBOX: "e2b", T3CLOUD_ALLOWED_EMAILS: "first@example.com,legacy@example.com" });
  const { provider, db } = harness.t3cloud.services;
  const attempts: string[] = [];
  provider.list = async ({ credentials: { apiKey } }) => {
    if (apiKey === "invalid-key") throw new Error("refused");
    return [];
  };
  provider.limits = async () => ({ cpus: 2, memoryGb: 4, diskGb: 10 });
  provider.prepare = async ({ credentials: { apiKey } }) => {
    attempts.push(apiKey!);
    throw new Error("Stop the test before creating a sandbox");
  };
  try {
    const first = await harness.signUp("first@example.com");
    const legacy = await harness.signUp("legacy@example.com");
    const builds = () => first.client.call(buildsList, { environmentId: "default" });
    expect((await first.client.call(accountGet, {})).sandboxAccount.configured).toBe(false);
    expect(await builds()).toEqual([]);
    await expect(first.client.call(accountSetSandboxKey, { apiKey: "invalid-key" })).rejects.toMatchObject({ code: "invalid_input" });
    expect(await builds()).toEqual([]);
    await first.client.call(accountSetSandboxKey, { apiKey: "first-key" });
    const [build] = await builds();
    expect(build.number).toBe(1);
    expect((await first.client.call(environmentsGet, { id: "default" })).resources).toEqual({ cpus: 2, memoryGb: 4, diskGb: 10 });
    await harness.t3cloud.fleet.waitForBuild(build.id);
    await first.client.call(accountSetSandboxKey, { apiKey: "rotated-key" });
    expect(await builds()).toHaveLength(1);
    const [env] = await legacy.client.call(environmentsList, {});
    expect(env.build).toBeNull();
    const error = "This organization has no E2B API key. Set one in Settings (or with `t3cloud account set-sandbox-key`).";
    await db.$client`insert into build (id, organization_id, environment_id, number, settings, status, error)
      select ${crypto.randomUUID()}, organization_id, id, 1, '{}'::jsonb, 'failed', ${error} from environment where id = ${env.id}`;
    await legacy.client.call(accountSetSandboxKey, { apiKey: "legacy-key" });
    const [retry] = await legacy.client.call(buildsList, { environmentId: "default" });
    expect(retry.number).toBe(2);
    await harness.t3cloud.fleet.waitForBuild(retry.id);
    expect(attempts).toEqual(["first-key", "legacy-key"]);
  } finally {
    await harness.close();
  }
}, 20_000);
