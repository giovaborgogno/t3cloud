import { afterAll, beforeAll, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import * as Effect from "effect/Effect";
import { HAS_SCREENS, SCREEN_TOOLS } from "../src/sandbox/t3os.ts";
import { startWithTwoProviders } from "./two-providers.ts";

let world: Awaited<ReturnType<typeof startWithTwoProviders>>;
const prepared: string[] = [];
const withScreens = new Set<string>();

beforeAll(async () => {
  world = await startWithTwoProviders();
  const { provider } = world.harness.t3cloud.services;
  const { create, snapshot, exec } = provider;
  Object.assign(provider, {
    prepare: async (...[, , , , system]: Parameters<typeof provider.prepare>) => {
      prepared.push(system);
      return system;
    },
    async create(...[account, spec]: Parameters<typeof create>) {
      const ref = await create(account, spec);
      if (withScreens.has(spec.source.kind === "snapshot" ? spec.source.id : spec.source.name)) withScreens.add(ref);
      return ref;
    },
    async snapshot(...[account, ref]: Parameters<typeof snapshot>) {
      const id = await snapshot(account, ref);
      if (withScreens.has(ref)) withScreens.add(id);
      return id;
    },
    exec: (...[account, ref, command, options]: Parameters<typeof exec>) =>
      exec(account, ref, command.replaceAll(HAS_SCREENS, String(withScreens.has(ref))), options),
  });
  withScreens.add("t3os");
  await world.alice.client.call(Ops.accountSetSandboxKey, { provider: "instabox", apiKey: "instabox-key-of-alice" });
}, 60_000);

afterAll(async () => {
  await world?.close();
}, 60_000);

const toolsOf = async (threadId: string) => {
  const client = await world.harness.t3cloud.fleet.clientFor(threadId);
  const { mcpServers } = await Effect.runPromise(client["server.getSettings"]!({}) as Effect.Effect<{ mcpServers: Record<string, unknown> }>);
  return mcpServers;
};

test("an environment runs t3os only where its provider has it", async () => {
  const { alice } = world;
  await alice.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: "daytona-key-of-alice", makeDefault: false });
  const create = (input: object) => alice.client.call(Ops.environmentsCreate, { name: "desktop", system: "t3os", ...input });
  await expect(create({ sandboxProvider: "daytona" })).rejects.toThrow(/Daytona cannot run t3os/);
  expect((await create({ sandboxProvider: "instabox" })).system).toBe("t3os");
  const update = (input: object) => alice.client.call(Ops.environmentsUpdate, { id: "desktop", ...input });
  await expect(update({ sandboxProvider: "daytona" })).rejects.toThrow(/cannot run t3os/);
  expect((await update({ sandboxProvider: "daytona", system: "linux" })).system).toBe("linux");
  await expect(update({ system: "t3os" })).rejects.toThrow(/cannot run t3os/);
}, 60_000);

test("only threads of a t3os environment get the screen tools, also after they sleep", async () => {
  const { alice, readyAfter, launch } = world;
  await alice.client.call(Ops.environmentsCreate, { name: "desk", system: "t3os" });
  await alice.client.call(Ops.environmentsCreate, { name: "plain" });
  await Promise.all([readyAfter(1, "desk"), readyAfter(1, "plain")]);
  expect(new Set(prepared)).toEqual(new Set(["linux", "t3os"]));
  const desk = await launch("desk");
  expect(await toolsOf(desk)).toMatchObject({ desktop: { enabled: true, transport: SCREEN_TOOLS.transport } });
  expect(await toolsOf(await launch("plain"))).not.toHaveProperty("desktop");
  await alice.client.call(Ops.threadsSleep, { id: desk });
  await alice.client.call(Ops.threadsWake, { id: desk });
  expect(await toolsOf(desk)).toHaveProperty("desktop");

  await alice.client.call(Ops.environmentsUpdate, { id: "desk", system: "linux" });
  await readyAfter(2, "desk");
  expect(await toolsOf(desk)).toHaveProperty("desktop");
  expect(await toolsOf(await launch("desk"))).not.toHaveProperty("desktop");
}, 120_000);
