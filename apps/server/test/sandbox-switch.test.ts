import { afterAll, beforeAll, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { accountFingerprint, LOCAL_ACCOUNT } from "../src/sandbox/provider.ts";
import { SandboxError } from "../src/sandbox/sdk/errors.ts";
import { until } from "./harness.ts";
import { DAYTONA_KEY, E2B_KEY, ROTATED, startWithTwoProviders } from "./two-providers.ts";

type World = Awaited<ReturnType<typeof startWithTwoProviders>>;
let world: World;

beforeAll(async () => {
  world = await startWithTwoProviders();
}, 60_000);

afterAll(async () => {
  await world?.close();
}, 60_000);

test("a provider needs its own key and all of its fields before it can be used", async () => {
  const { alice, refusal, providers } = world;
  const refused = (work: Promise<unknown>) => expect(work).rejects;
  await refused(alice.client.call(Ops.accountUseSandboxProvider, { provider: "daytona" })).toMatchObject({ code: "precondition_failed" });
  await refused(alice.client.call(Ops.accountSetSandboxKey, { provider: "vercel", apiKey: "vercel-token" })).toThrow(/teamId/);
  await refused(alice.client.call(Ops.accountSetSandboxKey, { provider: "docker", apiKey: "whatever" })).toThrow(/takes no key/);
  refusal.error = new SandboxError("bad key", { code: "auth", provider: "Daytona" });
  await refused(alice.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: DAYTONA_KEY })).toThrow("Daytona refused that API key.");
  refusal.error = new SandboxError("down", { code: "unavailable", provider: "Daytona" });
  await refused(alice.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: DAYTONA_KEY })).toThrow(/did not answer/);
  refusal.error = null;
  expect(await providers()).toEqual({ configured: [], active: undefined });
});

test("switching provider builds again there, and older threads stay where they are", async () => {
  const { alice, homes, strays, providers, readyAfter, launch, hostOf } = world;
  await alice.client.call(Ops.accountSetSandboxKey, { apiKey: E2B_KEY });
  await readyAfter(1);
  const older = await launch();
  expect((await hostOf(older)).provider).toBe("e2b");

  await alice.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: DAYTONA_KEY });
  expect(await providers()).toEqual({ configured: ["e2b", "daytona"], active: "daytona" });
  await readyAfter(2);
  const newer = await launch();
  const { provider, ref } = await hostOf(newer);
  expect(provider).toBe("daytona");
  expect(homes.get(ref)).toEqual({ provider: "daytona", credentials: { apiKey: DAYTONA_KEY } });

  await alice.client.call(Ops.threadsSleep, { id: older });
  await alice.client.call(Ops.threadsWake, { id: older });
  expect((await hostOf(older)).provider).toBe("e2b");
  await alice.client.call(Ops.threadsDelete, { id: older });

  await alice.client.call(Ops.accountUseSandboxProvider, { provider: "e2b" });
  expect((await providers()).active).toBe("e2b");
  await readyAfter(3);
  expect((await hostOf(await launch())).provider).toBe("e2b");
  expect(strays).toEqual([]);
}, 120_000);

test("a key of another account keeps older threads and builds again, and a rotated key changes nothing", async () => {
  const { harness, alice, machine, strays, environment, readyAfter, tryLaunch, launch, hostOf } = world;
  const thread = await launch();
  const doomed = await launch();
  const unreachable = await hostOf(doomed);
  const deleted = async () => {
    const [row] = await harness.t3cloud.services.db.$client`select thread_id, state from sandbox where provider_ref = ${unreachable.ref}`;
    return row;
  };
  await alice.client.call(Ops.threadsSleep, { id: thread });
  await alice.client.call(Ops.accountSetSandboxKey, { apiKey: "e2b-key-of-another-account" });
  expect((await environment()).build?.number).toBe(3);
  await expect(alice.client.call(Ops.threadsWake, { id: thread })).rejects.toThrow(/made with another key/);
  await alice.client.call(Ops.threadsDelete, { id: doomed });
  expect(await deleted()).toEqual({ thread_id: null, state: "deleting" });

  const early = await tryLaunch();
  expect(JSON.stringify(early.launched)).toContain("building it again");
  await readyAfter(4);
  await launch();

  await alice.client.call(Ops.accountSetSandboxKey, { apiKey: `${E2B_KEY}${ROTATED}` });
  await alice.client.call(Ops.threadsWake, { id: thread });
  await harness.t3cloud.services.db.$client`update sandbox set last_activity_at = now() - interval '2 hours' where provider_ref = ${unreachable.ref}`;
  await until(deleted, ({ state }) => state === "gone");
  expect((await machine.list(LOCAL_ACCOUNT)).map(({ ref }) => ref)).not.toContain(unreachable.ref);
  expect((await environment()).build?.number).toBe(4);
  const [row] = await harness.t3cloud.services.db.$client`select state, account_fingerprint from sandbox where thread_id = ${thread}`;
  expect(row).toEqual({ state: "awake", account_fingerprint: accountFingerprint({ provider: "e2b", credentials: { apiKey: `${E2B_KEY}${ROTATED}` } }) });
  expect(strays).toEqual([]);
}, 120_000);

test("the keys are sealed and the list never shows them", async () => {
  const { harness, alice } = world;
  const stored = JSON.stringify(await harness.t3cloud.services.db.$client`select * from sandbox_account`);
  const listed = JSON.stringify(await alice.client.call(Ops.accountSandboxProviders, {}));
  for (const key of [E2B_KEY, DAYTONA_KEY]) {
    expect(stored).not.toContain(key);
    expect(listed).not.toContain(key);
  }
});
