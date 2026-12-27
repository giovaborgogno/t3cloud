import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as Ops from "@t3cloud/contract";
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { readyEnvironment } from "./t3.ts";

let harness: Harness;
let alice: Member;

beforeAll(async () => {
  harness = await startHarness();
  alice = await harness.signUp("alice@example.com");
}, 60_000);

afterAll(async () => {
  await harness?.close();
}, 60_000);

test("an environment's sandbox size is kept, defaults to what the account allows, and changing it rebuilds", async () => {
  const plain = await readyEnvironment(alice, "sized-default");
  expect(plain.resources).toEqual({ cpus: 4, memoryGb: 8, diskGb: 25 });
  const big = { cpus: 8, memoryGb: 8, diskGb: 25 };
  const updated = await alice.client.call(Ops.environmentsUpdate, { id: plain.id, resources: big });
  expect(updated.resources).toEqual(big);
  expect(updated.build!.id).not.toBe(plain.readyBuild!.id);
  await harness.t3cloud.fleet.waitForBuild(updated.build!.id);
  const rows = await harness.t3cloud.services.db.$client`select settings from build where id = ${updated.build!.id}`;
  expect(rows[0].settings.resources).toEqual(big);
  await alice.client.call(Ops.environmentsDelete, { id: plain.id });
}, 60_000);

test("a build runs the setup script, logs it and keeps no env file", async () => {
  const environment = await readyEnvironment(alice, "web", {
    setupScript: 'echo "hello from setup $GREETING" && echo "leaking $SECRET_VALUE" && echo marker > made-by-setup.txt',
    variables: [
      { name: "GREETING", value: "world", secret: false },
      { name: "SECRET_VALUE", value: "do-not-log", secret: true },
    ],
  });
  const build = await alice.client.call(Ops.buildsGet, { id: environment.readyBuild!.id });
  expect(build.status).toBe("ready");
  const logs = await alice.client.call(Ops.buildsLogs, { id: build.id });
  expect(logs.done).toBe(true);
  const text = logs.lines.map((line) => line.text).join("\n");
  expect(text).toContain("hello from setup world");
  expect(text).not.toContain("do-not-log");
  expect(text).toContain("leaking ••••••");
  const later = await alice.client.call(Ops.buildsLogs, { id: build.id, after: logs.cursor });
  expect(later.lines).toEqual([]);
}, 60_000);

test("a build that prints without end keeps only the start of its log", async () => {
  const environment = await readyEnvironment(alice, "loud", { setupScript: "yes $(printf 'x%.0s' {1..1000}) | head -n 7000" });
  const [saved] = await harness.t3cloud.services.db.$client`
    select sum(length(text))::int as size, max(text) filter (where text like '%printed too much%') as notice from build_log where build_id = ${environment.readyBuild!.id}`;
  expect(saved.size).toBeGreaterThan(3_000_000);
  expect(saved.size).toBeLessThan(5_100_000);
  expect(saved.notice).toContain("printed too much");
}, 60_000);

test("a failing setup script fails the build with its exit code and keeps the last good build", async () => {
  const environment = await readyEnvironment(alice, "flaky", { setupScript: "echo ok" });
  const updated = await alice.client.call(Ops.environmentsUpdate, { id: environment.id, setupScript: "echo boom >&2; exit 7" });
  expect(updated.build?.status).toMatch(/queued|running/);
  const failed = await until(
    () => alice.client.call(Ops.environmentsGet, { id: environment.id }),
    (value) => value.build?.status === "failed",
  );
  expect(failed.build?.error).toContain("exit code 7");
  expect(failed.readyBuild?.id).toBe(environment.readyBuild!.id);
  const logs = await alice.client.call(Ops.buildsLogs, { id: failed.build!.id });
  expect(logs.lines.map((line) => line.text).join("\n")).toContain("boom");
}, 60_000);

test("starting a build while one runs returns the running one", async () => {
  const environment = await alice.client.call(Ops.environmentsCreate, { name: "busy", setupScript: "sleep 2" });
  const first = await alice.client.call(Ops.buildsStart, { environmentId: environment.id });
  const second = await alice.client.call(Ops.buildsStart, { environmentId: environment.id });
  expect(second.id).toBe(first.id);
  await until(
    () => alice.client.call(Ops.buildsGet, { id: first.id }),
    (value) => value.status === "ready",
  );
  const builds = await alice.client.call(Ops.buildsList, { environmentId: "busy" });
  expect(builds.length).toBe(1);
}, 60_000);

test("deleting an environment while it builds still deletes the snapshot the build takes", async () => {
  const snapshots = join(harness.config.localSandboxBase, "snapshots");
  const running = await harness.t3cloud.services.db.$client`select id from build where status in ('queued', 'running')`;
  for (const row of running) await harness.t3cloud.fleet.waitForBuild(row.id);
  const before = existsSync(snapshots) ? readdirSync(snapshots).length : 0;
  const created = await alice.client.call(Ops.environmentsCreate, { name: "hasty" });
  expect(created.build?.status === "queued" || created.build?.status === "running").toBe(true);
  await alice.client.call(Ops.environmentsDelete, { id: created.id });
  expect(existsSync(snapshots) ? readdirSync(snapshots).length : 0).toBe(before);
}, 60_000);

test("deleting an environment stops its build", async () => {
  const { id, build } = await alice.client.call(Ops.environmentsCreate, { name: "unwanted", setupScript: "sleep 50" });
  await until(
    () => alice.client.call(Ops.buildsLogs, { id: build!.id }),
    ({ lines }) => lines.some((line) => /setup script/i.test(line.text)),
  );
  const started = Date.now();
  await alice.client.call(Ops.environmentsDelete, { id });
  expect(Date.now() - started).toBeLessThan(20_000);
}, 60_000);

test("a build is ready before its sandbox is removed", async () => {
  const { db, provider } = harness.t3cloud.services;
  const removing = Promise.withResolvers<void>();
  const kill = provider.kill.bind(provider);
  const held = spyOn(provider, "kill").mockImplementation(async (account, ref) => {
    await removing.promise;
    await kill(account, ref);
  });
  try {
    const { build } = await alice.client.call(Ops.environmentsCreate, { name: "removed-later" });
    await until(() => alice.client.call(Ops.buildsGet, { id: build!.id }), ({ status }) => status === "ready");
    const states = async () => (await db.$client`select state from sandbox where build_id = ${build!.id}`).map((row: { state?: string }) => row.state);
    await until(states, ([state]) => state === "deleting");
    removing.resolve();
    await until(states, ([state]) => state === "gone");
  } finally {
    removing.resolve();
    held.mockRestore();
  }
}, 60_000);
