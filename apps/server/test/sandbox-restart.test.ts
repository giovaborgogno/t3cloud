import { afterAll, beforeAll, expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { Fleet } from "../src/core/fleet.ts";
import type { Services } from "../src/core/services.ts";
import { ShellHub } from "../src/core/shell.ts";
import { UseCases } from "../src/core/usecases.ts";
import { accountFingerprint, type CreateSandbox, type SandboxAccount } from "../src/sandbox/provider.ts";
import type { ListedSandbox, PlanBuilder } from "../src/sandbox/sdk/adapter.ts";
import { SandboxError } from "../src/sandbox/sdk/errors.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";

const E2B: SandboxAccount = { provider: "e2b", credentials: { apiKey: "e2b-key-of-the-server" } };
const DAYTONA: SandboxAccount = { provider: "daytona", credentials: { apiKey: "daytona-key-of-the-server" } };

const RACERS = ["racer-1", "racer-2", "racer-3", "racer-4", "racer-5"];

let harness: Harness;
let alice: Member;
const prepared: SandboxAccount[] = [];
const killed: { account: SandboxAccount; ref: string }[] = [];
const paused: string[] = [];
let refusePause = false;
let refuseKill = false;
let builder: string | null = null;
const pausedByProvider = new Set<string>();
let listed: ListedSandbox[] = [];
let timesListed = 0;
let create: ((spec: CreateSandbox) => Promise<string>) | null = null;

beforeAll(async () => {
  harness = await startHarness({
    T3CLOUD_SANDBOX: "e2b",
    E2B_API_KEY: E2B.credentials.apiKey!,
    T3CLOUD_ALLOWED_EMAILS: ["alice", "keeper", ...RACERS].map((name) => `${name}@example.com`).join(","),
  });
  Object.assign(harness.t3cloud.services.provider, {
    list: async () => {
      timesListed++;
      return listed;
    },
    create: async (_: SandboxAccount, spec: CreateSandbox) => create!(spec),
    limits: async () => ({ cpus: 8, memoryGb: 16, diskGb: 30 }),
    prepare: async (account: SandboxAccount, ...[, , , , , planBuilder]: [unknown, unknown, unknown, unknown, unknown, PlanBuilder]) => {
      prepared.push(account);
      if (create) return "template";
      if (builder) await (await planBuilder()).made(builder);
      throw new Error("Stop the test before creating a sandbox");
    },
    state: async (_: SandboxAccount, ref: string) => {
      if (pausedByProvider.has(ref)) return "paused";
      throw new Error("the provider is down");
    },
    pause: async (_: SandboxAccount, ref: string) => {
      if (refusePause) throw new Error("the provider is down");
      paused.push(ref);
    },
    kill: async (account: SandboxAccount, ref: string) => {
      if (refuseKill) throw new Error("the provider is down");
      killed.push({ account, ref });
    },
  });
  alice = await harness.signUp("alice@example.com");
}, 30_000);

afterAll(() => harness?.close());

const sql = () => harness.t3cloud.services.db.$client;
const builds = () => alice.client.call(Ops.buildsList, { environmentId: "default" });
const finished = (count: number) => until(builds, (all) => all.length === count && all.every(({ status }) => status === "failed"));

async function restarted<T>(config: Partial<Services["config"]>, use: (fleet: Fleet, usecases: UseCases) => Promise<T>) {
  const services = { ...harness.t3cloud.services, config: { ...harness.config, ...config } };
  const fleet = new Fleet(services, new ShellHub());
  await fleet.boot();
  try {
    return await use(fleet, new UseCases(services, fleet));
  } finally {
    await fleet.stop();
  }
}

test("a server that changes its own provider builds again there once, and still reaches the old one", async () => {
  await finished(1);
  await sql()`insert into thread (id, organization_id, environment_id, project_id, owner_user_id)
    select 'older', organization_id, id, 'project', ${alice.userId} from environment`;
  await sql()`insert into sandbox (id, organization_id, thread_id, sandbox_provider, provider_ref, root, state)
    select 'older-box', organization_id, 'older', 'e2b', 'e2b-ref', '/t3cloud', 'asleep' from thread where id = 'older'`;
  const moved = { sandboxProvider: "daytona", deploymentCredentials: { e2b: E2B.credentials, daytona: DAYTONA.credentials } } as const;
  await restarted(moved, async (fleet, usecases) => {
    await usecases.buildAfterRestart();
    await finished(2);
    await usecases.buildAfterRestart();
    expect(await builds()).toHaveLength(2);
    await fleet.deleteThread("older");
  });
  expect(prepared).toEqual([E2B, DAYTONA]);
  expect(killed).toEqual([{ account: E2B, ref: "e2b-ref" }]);
});

async function running(threadId: string, fingerprint: string | null = null) {
  await sql()`insert into thread (id, organization_id, environment_id, project_id, owner_user_id)
    select ${threadId}, organization_id, id, 'project', ${alice.userId} from environment where created_by = ${alice.userId}`;
  await sql()`insert into sandbox (id, organization_id, thread_id, sandbox_provider, provider_ref, root, state, t3_token, account_fingerprint)
    select ${threadId}, organization_id, id, 'e2b', ${`${threadId}-ref`}, '/t3cloud', 'awake', 'sealed', ${fingerprint} from thread where id = ${threadId}`;
}
const passTime = (id: string) => sql()`update sandbox set last_activity_at = now() - interval '2 hours' where id = ${id}`;
const stateOf = async (id: string) => (await sql()`select state from sandbox where id = ${id}`)[0].state as string;

test("a sandbox out of reach is paused even after two quick restarts and a failed pause", async () => {
  await running("left");
  paused.length = 0;
  await restarted({}, async () => undefined);
  await restarted({}, async (fleet) => {
    await fleet["finishLeftovers"]();
    expect(paused).toEqual([]);
    await passTime("left");
    refusePause = true;
    await fleet["finishLeftovers"]();
    expect(await stateOf("left")).toBe("awake");
    refusePause = false;
    await fleet["finishLeftovers"]();
    expect(await stateOf("left")).toBe("awake");
    await passTime("left");
    await fleet["finishLeftovers"]();
  });
  expect(await stateOf("left")).toBe("asleep");
  expect(paused).toEqual(["left-ref"]);
});

test("a sandbox its provider paused during the restart stays asleep", async () => {
  await running("dozed");
  pausedByProvider.add("dozed-ref");
  paused.length = 0;
  await restarted({}, () => until(() => stateOf("dozed"), (state) => state === "asleep"));
  expect(paused).toEqual([]);
});

test("a sandbox that could not be removed is removed later, and its thread is gone at once", async () => {
  await running("doomed");
  killed.length = 0;
  refuseKill = true;
  await restarted({}, async (fleet) => {
    await fleet.deleteThread("doomed");
    expect(await sql()`select id from thread where id = 'doomed'`).toHaveLength(0);
    expect(await stateOf("doomed")).toBe("deleting");
    refuseKill = false;
    await passTime("doomed");
    await fleet["finishLeftovers"]();
  });
  expect(await stateOf("doomed")).toBe("gone");
  expect(killed).toEqual([{ account: E2B, ref: "doomed-ref" }]);
});

async function starting(threadId: string, ref: string | null) {
  await sql()`insert into thread (id, organization_id, environment_id, project_id, owner_user_id)
    select ${threadId}, organization_id, id, 'project', ${alice.userId} from environment where created_by = ${alice.userId}`;
  await sql()`insert into sandbox (id, organization_id, thread_id, sandbox_provider, provider_ref, root, state)
    select ${threadId}, organization_id, id, 'e2b', ${ref}, '', 'starting' from thread where id = ${threadId}`;
}
const passStart = async (id: string) => {
  await sql()`update sandbox set created_at = now() - interval '20 minutes' where id = ${id}`;
  await sql()`update thread set created_at = now() - interval '20 minutes' where id = ${id}`;
};
const threadsLeft = async (...ids: string[]) => (await sql()`select id from thread where id in ${sql()(ids)} order by id`).map(({ id }: { id: string }) => id);

test("a thread the old server is still starting survives the new one, and is removed only once abandoned", async () => {
  await starting("half-started", "half-started-ref");
  killed.length = 0;
  paused.length = 0;
  await restarted({}, async (fleet) => {
    await fleet["finishLeftovers"]();
    expect(await stateOf("half-started")).toBe("starting");
    expect(await threadsLeft("half-started")).toEqual(["half-started"]);
    await passStart("half-started");
    await fleet["finishLeftovers"]();
  });
  expect(await threadsLeft("half-started")).toEqual([]);
  expect(await stateOf("half-started")).toBe("gone");
  expect(killed).toEqual([{ account: E2B, ref: "half-started-ref" }]);
  expect(paused).toEqual([]);
});

test("a thread left without a sandbox is removed, and one that ever ran is not", async () => {
  await running("ran-before");
  await starting("never-ran", "never-ran-ref");
  await sql()`delete from sandbox where id = 'never-ran'`;
  await restarted({}, async (fleet) => {
    await fleet["finishLeftovers"]();
    expect(await threadsLeft("never-ran", "ran-before")).toEqual(["never-ran", "ran-before"]);
    await passStart("never-ran");
    await passStart("ran-before");
    await fleet["finishLeftovers"]();
  });
  expect(await threadsLeft("never-ran", "ran-before")).toEqual(["ran-before"]);
});

test("a sandbox whose server died before recording its address is found by its label, and no other is touched", async () => {
  await starting("unrecorded", null);
  await sql()`update sandbox set thread_id = null where id = 'unrecorded'`;
  await passStart("unrecorded");
  listed = [
    { ref: "of-another-server", metadata: { t3cloud: "thread", t3cloudSandbox: "elsewhere" }, state: "running" },
    { ref: "unlabelled", metadata: { t3cloud: "thread" }, state: "running" },
    { ref: "unrecorded-ref", metadata: { t3cloud: "thread", t3cloudSandbox: "unrecorded" }, state: "running" },
  ];
  killed.length = 0;
  await restarted({}, (fleet) => fleet["finishLeftovers"]());
  listed = [];
  expect(await stateOf("unrecorded")).toBe("gone");
  expect(killed).toEqual([{ account: E2B, ref: "unrecorded-ref" }]);
});

test("a restart removes the image builder and the build sandbox it interrupted", async () => {
  killed.length = 0;
  await sql()`insert into sandbox (id, organization_id, build_id, provider_ref, root, state)
    select 'builder', organization_id, id, 'builder-ref', '/t3cloud', 'awake' from build where number = 1`;
  await restarted({}, () => until(() => stateOf("builder"), (state) => state === "gone"));
  expect(killed).toEqual([{ account: E2B, ref: "builder-ref" }]);
});

test("an image builder is recorded while it runs and removed after its build", async () => {
  killed.length = 0;
  builder = "live-builder";
  await alice.client.call(Ops.buildsStart, { environmentId: "default" });
  await finished(3);
  builder = null;
  const [row] = await sql()`select state, account_fingerprint, thread_id from sandbox where provider_ref = 'live-builder'`;
  expect(row).toEqual({ state: "gone", account_fingerprint: accountFingerprint(E2B), thread_id: null });
  expect(killed).toEqual([{ account: E2B, ref: "live-builder" }]);
});

const failedBuild = async (number: number, provider: typeof create) => {
  killed.length = 0;
  timesListed = 0;
  create = provider;
  await alice.client.call(Ops.buildsStart, { environmentId: "default" });
  await finished(number);
  create = null;
  const [row] = await sql()`select sandbox.id from sandbox join build on build.id = build_id where number = ${number}`;
  return row.id as string;
};

test("a build sandbox the provider made without answering is removed", async () => {
  const id = await failedBuild(4, async ({ metadata }) => {
    listed = [{ ref: "unanswered", metadata, state: "running" }];
    throw new SandboxError("no answer in time", { code: "timeout", provider: "E2B" });
  });
  await until(() => stateOf(id), (state) => state === "gone");
  listed = [];
  expect(killed).toEqual([{ account: E2B, ref: "unanswered" }]);
});

test("a sandbox the provider refused to make is not looked for", async () => {
  const id = await failedBuild(5, async () => {
    throw new SandboxError("no more sandboxes", { code: "quota", provider: "E2B" });
  });
  expect(await stateOf(id)).toBe("gone");
  expect(timesListed).toBe(0);
});

test("a build sandbox that appears after the restart that interrupted it is still removed", async () => {
  killed.length = 0;
  timesListed = 0;
  await sql()`insert into sandbox (id, organization_id, build_id, root, state)
    select 'late', organization_id, id, '', 'starting' from build where number = 1`;
  await restarted({}, async (fleet) => {
    await until(async () => timesListed, (times) => times === 1);
    listed = [{ ref: "late-ref", metadata: { t3cloud: "build", t3cloudSandbox: "late" }, state: "running" }];
    await fleet["finishLeftovers"]();
    expect(killed).toEqual([]);
    await sql()`update sandbox set last_activity_at = now() - interval '11 minutes' where id = 'late'`;
    await fleet["finishLeftovers"]();
  });
  listed = [];
  expect(await stateOf("late")).toBe("gone");
  expect(killed).toEqual([{ account: E2B, ref: "late-ref" }]);
});

test("a sandbox that never appears is forgotten after ten minutes", async () => {
  await sql()`insert into sandbox (id, organization_id, build_id, root, state)
    select 'never-made', organization_id, id, '', 'starting' from build where number = 1`;
  await restarted({}, async (fleet) => {
    await until(() => stateOf("never-made"), (state) => state === "deleting");
    await sql()`update sandbox set last_activity_at = now() - interval '11 minutes', created_at = now() - interval '11 minutes' where id = 'never-made'`;
    await fleet["finishLeftovers"]();
  });
  expect(await stateOf("never-made")).toBe("gone");
});

test("a build that nothing is running any more does not block the next one", async () => {
  await sql()`update build set status = 'running' where number = 5`;
  await alice.client.call(Ops.buildsStart, { environmentId: "default" });
  await finished(6);
});

test("an organization's own key leaves the sandboxes of the server's account within reach", async () => {
  await running("made-before-fingerprints");
  await running("made-with-the-servers-key", accountFingerprint(E2B));
  killed.length = 0;
  await alice.client.call(Ops.accountSetSandboxKey, { apiKey: "e2b-key-of-alice" });
  const { fleet } = harness.t3cloud;
  for (const id of ["made-before-fingerprints", "made-with-the-servers-key"]) await fleet.deleteThread(id);
  expect(killed.map(({ account }) => account)).toEqual([E2B, E2B]);
});

test("two keys saved at the same time leave exactly one provider in use", async () => {
  for (const racer of RACERS) {
    const member = await harness.signUp(`${racer}@example.com`);
    await Promise.all([
      member.client.call(Ops.accountSetSandboxKey, { apiKey: "e2b-key-of-racer" }),
      member.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: "daytona-key-of-racer" }),
    ]);
    const listed = await member.client.call(Ops.accountSandboxProviders, {});
    expect(listed.filter(({ active }) => active)).toHaveLength(1);
    expect(listed.filter(({ configured }) => configured)).toHaveLength(2);
  }
}, 30_000);

test("a key saved only for environments to choose leaves the server's provider as the default", async () => {
  const keeper = await harness.signUp("keeper@example.com");
  const active = async () => (await keeper.client.call(Ops.accountSandboxProviders, {})).filter((provider) => provider.active).map(({ id }) => id);
  const fromDeployment = async () => (await keeper.client.call(Ops.accountGet, {})).sandboxAccount.fromDeployment;
  await keeper.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: "daytona-key-of-keeper", makeDefault: false });
  expect([await active(), await fromDeployment()]).toEqual([["e2b"], true]);
  await keeper.client.call(Ops.accountSetSandboxKey, { provider: "e2b", apiKey: "e2b-key-of-keeper", makeDefault: false });
  expect([await active(), await fromDeployment()]).toEqual([["e2b"], false]);
});

test("an environment cannot choose a provider the server only keeps for older threads", async () => {
  const [{ organization_id: organizationId }] = await sql()`select organization_id from environment where created_by = ${alice.userId}`;
  await restarted({ deploymentCredentials: { e2b: E2B.credentials, daytona: DAYTONA.credentials } }, async (_, usecases) => {
    const actor = { organizationId, userId: alice.userId } as Parameters<UseCases["environmentsUpdate"]>[0];
    await expect(usecases.environmentsUpdate(actor, { id: "default", sandboxProvider: "daytona" })).rejects.toThrow("Set a Daytona API key first.");
  });
});
