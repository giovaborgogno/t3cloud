import { afterAll, beforeAll, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { DAYTONA_KEY, E2B_KEY, startWithTwoProviders } from "./two-providers.ts";

type World = Awaited<ReturnType<typeof startWithTwoProviders>>;
let world: World;

beforeAll(async () => {
  world = await startWithTwoProviders();
}, 60_000);

afterAll(async () => {
  await world?.close();
}, 60_000);

test("each environment runs on the provider it chose, and the rest follow the default", async () => {
  const { alice, strays, environment, providers, readyAfter, launch, hostOf } = world;
  await alice.client.call(Ops.accountSetSandboxKey, { apiKey: E2B_KEY });
  await readyAfter(1);
  await alice.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: DAYTONA_KEY, makeDefault: false });
  expect((await providers()).active).toBe("e2b");
  expect((await environment()).build?.number).toBe(1);

  const pinned = await alice.client.call(Ops.environmentsCreate, { name: "pinned", sandboxProvider: "daytona" });
  const follower = await alice.client.call(Ops.environmentsCreate, { name: "follower" });
  expect([pinned.sandboxProvider, follower.sandboxProvider]).toEqual(["daytona", null]);
  await Promise.all([readyAfter(1, "pinned"), readyAfter(1, "follower")]);
  const onDaytona = await launch("pinned");
  const onE2b = await launch("follower");
  expect((await hostOf(onDaytona)).provider).toBe("daytona");
  expect((await hostOf(onE2b)).provider).toBe("e2b");

  await alice.client.call(Ops.accountUseSandboxProvider, { provider: "daytona" });
  await Promise.all([readyAfter(2, "follower"), readyAfter(2)]);
  await alice.client.call(Ops.accountUseSandboxProvider, { provider: "e2b" });
  await Promise.all([readyAfter(3, "follower"), readyAfter(3)]);
  expect((await environment("pinned")).build?.number).toBe(1);

  await alice.client.call(Ops.environmentsUpdate, { id: "follower", sandboxProvider: "daytona" });
  await readyAfter(4, "follower");
  expect((await hostOf(await launch("follower"))).provider).toBe("daytona");
  await alice.client.call(Ops.threadsSleep, { id: onE2b });
  await alice.client.call(Ops.threadsWake, { id: onE2b });
  expect((await hostOf(onE2b)).provider).toBe("e2b");

  expect((await alice.client.call(Ops.environmentsUpdate, { id: "pinned", sandboxProvider: null })).sandboxProvider).toBeNull();
  await readyAfter(2, "pinned");
  expect((await hostOf(await launch("pinned"))).provider).toBe("e2b");
  expect(strays).toEqual([]);
}, 240_000);

test("an environment takes a provider's sizes and limits from the one it chose", async () => {
  const { alice, environment } = world;
  const update = (input: object) => alice.client.call(Ops.environmentsUpdate, { id: "pinned", ...input });
  await expect(update({ sandboxProvider: "vercel" })).rejects.toMatchObject({ code: "precondition_failed" });
  await expect(update({ sandboxProvider: "docker" })).rejects.toThrow(/takes no key/);
  await expect(alice.client.call(Ops.environmentsCreate, { name: "nowhere", sandboxProvider: "vercel" })).rejects.toMatchObject({ code: "precondition_failed" });

  await alice.client.call(Ops.accountSetSandboxKey, { provider: "upstash", apiKey: "upstash-key-of-alice", makeDefault: false });
  const listed = await alice.client.call(Ops.accountSandboxProviders, {});
  expect(listed.find(({ id }) => id === "upstash")?.limits).toEqual({ cpus: 8, memoryGb: 16, diskGb: 30 });
  expect(listed.find(({ id }) => id === "vercel")?.limits).toBeNull();

  const size = { cpus: 4, memoryGb: 8, diskGb: 5 };
  expect((await update({ resources: size })).resources).toEqual(size);
  await expect(update({ sandboxProvider: "upstash", resources: size })).rejects.toThrow(/Upstash Box has no/);
  expect((await update({ sandboxProvider: "upstash" })).resources).toEqual({ cpus: 4, memoryGb: 8, diskGb: 20 });
  await expect(update({ resources: size })).rejects.toThrow(/Upstash Box has no/);

  const network = { mode: "limited" as const, hosts: ["*.example.com"], packageManagers: false };
  await expect(update({ network })).rejects.toThrow(/exact host names/);
  await update({ sandboxProvider: null, network });
  await expect(update({ sandboxProvider: "daytona" })).rejects.toThrow(/exact host names/);
  expect((await environment("pinned")).sandboxProvider).toBeNull();
});

test("an environment asks only for what its provider can do", async () => {
  const { alice, environment } = world;
  await alice.client.call(Ops.accountUseSandboxProvider, { provider: "daytona" });
  const network = { mode: "limited" as const, hosts: ["*.example.com"], packageManagers: false };
  await expect(alice.client.call(Ops.environmentsUpdate, { id: "default", network })).rejects.toThrow(/exact host names/);
});
