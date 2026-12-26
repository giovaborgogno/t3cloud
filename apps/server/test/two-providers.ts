import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { sandboxGate } from "../src/sandbox/gate.ts";
import { localSandboxes } from "../src/sandbox/local.ts";
import { LOCAL_ACCOUNT, type SandboxAccount, type SandboxProvider } from "../src/sandbox/provider.ts";
import { SandboxError } from "../src/sandbox/sdk/errors.ts";
import { startHarness, until } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import payloads from "./fixtures/t3-payloads.json" with { type: "json" };
import { launchPayload, openRpc, pair } from "./t3.ts";

const bin = join(dirname(Bun.resolveSync("t3/package.json", import.meta.dir)), "..", ".bin");
export const E2B_KEY = "e2b-key-of-alice";
export const DAYTONA_KEY = "daytona-key-of-alice";
export const ROTATED = "#rotated";

export async function startWithTwoProviders() {
  const base = mkdtempSync(join(tmpdir(), "t3cloud-switch-"));
  const machine = sandboxGate({ local: localSandboxes({ base, binPath: bin }) });
  const homes = new Map<string, SandboxAccount>();
  const strays: string[] = [];
  const refusal: { error: Error | null } = { error: null };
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
  const provider: SandboxProvider = {
    root: (_, ref) => machine.root(LOCAL_ACCOUNT, ref),
    inputChars: () => machine.inputChars(LOCAL_ACCOUNT),
    limits: async () => ({ cpus: 8, memoryGb: 16, diskGb: 30 }),
    prepare: async () => "template",
    async create(account, spec) {
      if (spec.source.kind === "snapshot") owned(account, spec.source.id);
      const ref = await machine.create(LOCAL_ACCOUNT, spec);
      homes.set(ref, account);
      return ref;
    },
    async snapshot(account, ref) {
      const id = await machine.snapshot(owned(account, ref), ref);
      homes.set(id, account);
      return id;
    },
    deleteSnapshot: async (account, id) => machine.deleteSnapshot(owned(account, id), id),
    exec: async (account, ref, ...rest) => machine.exec(owned(account, ref), ref, ...rest),
    spawn: async (account, ref, command) => machine.spawn(owned(account, ref), ref, command),
    writeFile: async (account, ref, ...rest) => machine.writeFile(owned(account, ref), ref, ...rest),
    pause: async (account, ref) => machine.pause(owned(account, ref), ref),
    resume: async (account, ref) => machine.resume(owned(account, ref), ref),
    kill: async (account, ref) => (reaches(account, ref) ? machine.kill(LOCAL_ACCOUNT, ref) : undefined),
    state: async (account, ref) => (reaches(account, ref) ? machine.state(LOCAL_ACCOUNT, ref) : "gone"),
    keepAlive: async (account, ref) => machine.keepAlive(owned(account, ref), ref),
    endpoint: async (account, ref, port) => machine.endpoint(owned(account, ref), ref, port),
    async list(account) {
      if (refusal.error) throw refusal.error;
      return (await machine.list(LOCAL_ACCOUNT)).filter(({ ref }) => homes.get(ref)?.provider === account.provider);
    },
  };

  const harness = await startHarness({ T3CLOUD_SANDBOX: "e2b" });
  Object.assign(harness.t3cloud.services.provider, provider);
  const alice = await harness.signUp("alice@example.com");
  let rpc: RawRpc | undefined;
  const environment = (id = "default") => alice.client.call(Ops.environmentsGet, { id });
  const providers = async () => {
    const all = await alice.client.call(Ops.accountSandboxProviders, {});
    return { configured: all.filter((provider) => provider.configured).map(({ id }) => id), active: all.find((provider) => provider.active)?.id };
  };
  const readyAfter = (number: number, id = "default") =>
    until(() => environment(id), ({ build }) => {
      if (build?.status === "failed") throw new Error(build.error ?? "the build failed");
      return build?.status === "ready" && build.number >= number;
    }, 60_000);

  async function tryLaunch(environmentId = "default") {
    const opened = (rpc ??= await openRpc(harness, (await pair(harness, alice)).token));
    const { id, repositories } = await environment(environmentId);
    expect(repositories).toEqual([]);
    const shell = await opened.call("orchestration.subscribeShell", (payloads as Record<string, unknown>)["orchestration.subscribeShell"], 1);
    const { projects } = (shell.chunks[0] as { snapshot: { projects: { id: string }[] } }).snapshot;
    expect(projects.map((project) => project.id)).toContain(id);
    const threadId = crypto.randomUUID();
    return { threadId, launched: await opened.call("orchestration.launchThread", launchPayload(id, threadId), 1, 60_000) };
  }

  async function launch(environmentId?: string) {
    const { threadId, launched } = await tryLaunch(environmentId);
    expect(failureTag(launched)).toBeNull();
    return threadId;
  }

  const hostOf = async (threadId: string) => {
    const [row] = await harness.t3cloud.services.db.$client`select sandbox_provider, provider_ref from sandbox where thread_id = ${threadId}`;
    return { provider: row.sandbox_provider as string, ref: row.provider_ref as string };
  };

  return {
    harness, alice, machine, homes, strays, refusal, environment, providers, readyAfter, tryLaunch, launch, hostOf,
    close: async () => {
      rpc?.close();
      await harness.close();
      for (const { ref } of await machine.list(LOCAL_ACCOUNT)) await machine.kill(LOCAL_ACCOUNT, ref).catch(() => undefined);
      rmSync(base, { recursive: true, force: true });
    },
  };
}
