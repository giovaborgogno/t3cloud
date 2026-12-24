import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as Ops from "@t3cloud/contract";
import { sandboxGate } from "../src/sandbox/gate.ts";
import { localSandboxes } from "../src/sandbox/local.ts";
import { accountFingerprint, LOCAL_ACCOUNT, type SandboxAccount, type SandboxProvider } from "../src/sandbox/provider.ts";
import { SandboxError } from "../src/sandbox/sdk/errors.ts";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import payloads from "./fixtures/t3-payloads.json" with { type: "json" };
import { launchPayload, openRpc, pair } from "./t3.ts";

const base = mkdtempSync(join(tmpdir(), "t3cloud-switch-"));
const bin = join(dirname(Bun.resolveSync("t3/package.json", import.meta.dir)), "..", ".bin");
const E2B_KEY = "e2b-key-of-alice";
const DAYTONA_KEY = "daytona-key-of-alice";
const ROTATED = "#rotated";

let harness: Harness;
let alice: Member;
let rpc: RawRpc;
let machine: SandboxProvider | undefined;
let refuse: Error | null = null;
const homes = new Map<string, SandboxAccount>();
const strays: string[] = [];

function behindTwoProviders(): SandboxProvider {
  const here = sandboxGate({ local: localSandboxes({ base, binPath: bin }) });
  machine = here;
  const ownerOf = ({ credentials }: SandboxAccount) => credentials.apiKey!.replace(ROTATED, "");
  const reaches = (account: SandboxAccount, ref: string) => {
    const home = homes.get(ref);
    if (home && home.provider !== account.provider) strays.push(`${ref} is ${home.provider}'s, asked with ${account.provider}'s key`);
    return !home || ownerOf(home) === ownerOf(account);
  };
  const owned = (account: SandboxAccount, ref: string) => {
    if (!reaches(account, ref)) throw new SandboxError("no such sandbox", { code: "not_found", provider: account.provider });
    return LOCAL_ACCOUNT;
  };
  return {
    root: (_, ref) => here.root(LOCAL_ACCOUNT, ref),
    limits: async () => ({ cpus: 8, memoryGb: 16, diskGb: 30 }),
    prepare: async () => "template",
    async create(account, spec) {
      if (spec.source.kind === "snapshot") owned(account, spec.source.id);
      const ref = await here.create(LOCAL_ACCOUNT, spec);
      homes.set(ref, account);
      return ref;
    },
    async snapshot(account, ref) {
      const id = await here.snapshot(owned(account, ref), ref);
      homes.set(id, account);
      return id;
    },
    deleteSnapshot: async (account, id) => here.deleteSnapshot(owned(account, id), id),
    exec: async (account, ref, ...rest) => here.exec(owned(account, ref), ref, ...rest),
    spawn: async (account, ref, command) => here.spawn(owned(account, ref), ref, command),
    writeFile: async (account, ref, ...rest) => here.writeFile(owned(account, ref), ref, ...rest),
    pause: async (account, ref) => here.pause(owned(account, ref), ref),
    resume: async (account, ref) => here.resume(owned(account, ref), ref),
    kill: async (account, ref) => (reaches(account, ref) ? here.kill(LOCAL_ACCOUNT, ref) : undefined),
    state: async (account, ref) => (reaches(account, ref) ? here.state(LOCAL_ACCOUNT, ref) : "gone"),
    keepAlive: async (account, ref) => here.keepAlive(owned(account, ref), ref),
    endpoint: async (account, ref, port) => here.endpoint(owned(account, ref), ref, port),
    async list(account) {
      if (refuse) throw refuse;
      return (await here.list(LOCAL_ACCOUNT)).filter(({ ref }) => homes.get(ref)?.provider === account.provider);
    },
  };
}

const environment = () => alice.client.call(Ops.environmentsGet, { id: "default" });
const providers = async () => {
  const all = await alice.client.call(Ops.accountSandboxProviders, {});
  return { configured: all.filter((provider) => provider.configured).map(({ id }) => id), active: all.find((provider) => provider.active)?.id };
};
const readyAfter = (number: number) =>
  until(environment, ({ build }) => {
    if (build?.status === "failed") throw new Error(build.error ?? "the build failed");
    return build?.status === "ready" && build.number >= number;
  }, 60_000);

async function tryLaunch() {
  const shell = await rpc.call("orchestration.subscribeShell", (payloads as Record<string, unknown>)["orchestration.subscribeShell"], 1);
  const { projects } = (shell.chunks[0] as { snapshot: { projects: { id: string }[] } }).snapshot;
  const threadId = crypto.randomUUID();
  return { threadId, launched: await rpc.call("orchestration.launchThread", launchPayload(projects[0]!.id, threadId), 1, 60_000) };
}

async function launch() {
  const { threadId, launched } = await tryLaunch();
  expect(failureTag(launched)).toBeNull();
  return threadId;
}

const hostOf = async (threadId: string) => {
  const [row] = await harness.t3cloud.services.db.$client`select sandbox_provider, provider_ref from sandbox where thread_id = ${threadId}`;
  return { provider: row.sandbox_provider as string, ref: row.provider_ref as string };
};

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SANDBOX: "e2b" });
  Object.assign(harness.t3cloud.services.provider, behindTwoProviders());
  alice = await harness.signUp("alice@example.com");
}, 60_000);

afterAll(async () => {
  rpc?.close();
  await harness?.close();
  for (const { ref } of (await machine?.list(LOCAL_ACCOUNT)) ?? []) await machine?.kill(LOCAL_ACCOUNT, ref).catch(() => undefined);
  rmSync(base, { recursive: true, force: true });
}, 60_000);

test("a provider needs its own key and all of its fields before it can be used", async () => {
  const refusal = (work: Promise<unknown>) => expect(work).rejects;
  await refusal(alice.client.call(Ops.accountUseSandboxProvider, { provider: "daytona" })).toMatchObject({ code: "precondition_failed" });
  await refusal(alice.client.call(Ops.accountSetSandboxKey, { provider: "vercel", apiKey: "vercel-token" })).toThrow(/teamId/);
  await refusal(alice.client.call(Ops.accountSetSandboxKey, { provider: "docker", apiKey: "whatever" })).toThrow(/takes no key/);
  refuse = new SandboxError("bad key", { code: "auth", provider: "Daytona" });
  await refusal(alice.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: DAYTONA_KEY })).toThrow("Daytona refused that API key.");
  refuse = new SandboxError("down", { code: "unavailable", provider: "Daytona" });
  await refusal(alice.client.call(Ops.accountSetSandboxKey, { provider: "daytona", apiKey: DAYTONA_KEY })).toThrow(/did not answer/);
  refuse = null;
  expect(await providers()).toEqual({ configured: [], active: undefined });
});

test("switching provider builds again there, and older threads stay where they are", async () => {
  await alice.client.call(Ops.accountSetSandboxKey, { apiKey: E2B_KEY });
  await readyAfter(1);
  rpc = await openRpc(harness, (await pair(harness, alice)).token);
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

  const refused = await tryLaunch();
  expect(JSON.stringify(refused.launched)).toContain("building it again");
  await readyAfter(4);
  await launch();

  await alice.client.call(Ops.accountSetSandboxKey, { apiKey: `${E2B_KEY}${ROTATED}` });
  await alice.client.call(Ops.threadsWake, { id: thread });
  await harness.t3cloud.services.db.$client`update sandbox set last_activity_at = now() - interval '2 hours' where provider_ref = ${unreachable.ref}`;
  await until(deleted, ({ state }) => state === "gone");
  expect((await machine!.list(LOCAL_ACCOUNT)).map(({ ref }) => ref)).not.toContain(unreachable.ref);
  expect((await environment()).build?.number).toBe(4);
  const [row] = await harness.t3cloud.services.db.$client`select state, account_fingerprint from sandbox where thread_id = ${thread}`;
  expect(row).toEqual({ state: "awake", account_fingerprint: accountFingerprint({ provider: "e2b", credentials: { apiKey: `${E2B_KEY}${ROTATED}` } }) });
  expect(strays).toEqual([]);
}, 120_000);

test("an environment asks only for what its provider can do", async () => {
  await alice.client.call(Ops.accountUseSandboxProvider, { provider: "daytona" });
  const network = { mode: "limited" as const, hosts: ["*.example.com"], packageManagers: false };
  await expect(alice.client.call(Ops.environmentsUpdate, { id: "default", network })).rejects.toThrow(/exact host names/);
});

test("the keys are sealed and the list never shows them", async () => {
  const stored = JSON.stringify(await harness.t3cloud.services.db.$client`select * from sandbox_account`);
  const listed = JSON.stringify(await alice.client.call(Ops.accountSandboxProviders, {}));
  for (const key of [E2B_KEY, DAYTONA_KEY]) {
    expect(stored).not.toContain(key);
    expect(listed).not.toContain(key);
  }
});
