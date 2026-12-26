import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { repositoryGroupingDisplayNameOf, repositoryGroupingKeyOf, type RepositoryIdentity } from "@t3tools/contracts/environment";
import * as Ops from "@t3cloud/contract";
import { httpsRemote, repositoryIdentity, repositoryKey } from "../src/core/repository-identity.ts";
import { cloneLocally, connectGitHub } from "./fixtures/github.ts";
import payloads from "./fixtures/t3-payloads.json" with { type: "json" };
import { startHarness, until, type Harness, type Member } from "./harness.ts";
import { failureTag, type RawRpc } from "./rpc.ts";
import { decodes, openRpc, pair } from "./t3.ts";

type Clone = { projectId: string; phase: string; error: string | null; startedAt: string; repository: { nameWithOwner: string } | null };
type Project = { id: string; title: string; workspaceRoot: string; repositoryIdentity?: { canonicalKey: string } };

let harness: Harness;
let alice: Member;
let bob: Member;
let rpc: RawRpc;
let bobRpc: RawRpc;
let hold: Promise<void> = Promise.resolve();

const clones = async (from = rpc) => (await from.call("subscribeProjectClones", {})).chunks[0] as Clone[];
const cloneOf = async (projectId: string) => (await clones()).find((clone) => clone.projectId === projectId);
const projects = async (from = rpc) => {
  const shell = await from.call("orchestration.subscribeShell", (payloads as Record<string, unknown>)["orchestration.subscribeShell"]);
  decodes("orchestration.subscribeShell", shell.chunks[0]);
  return (shell.chunks[0] as { snapshot: { projects: Project[] } }).snapshot.projects;
};
const start = (projectId: string, input: Record<string, unknown>, from = rpc) => from.call("projectClone.start", {
  projectId, title: "demo", createdAt: new Date().toISOString(), destinationPath: "~/code/demo", ...input,
});

beforeAll(async () => {
  harness = await startHarness({ T3CLOUD_SIGNUP: "open" });
  alice = await harness.signUp("alice@example.com");
  bob = await harness.signUp("bob@example.com");
  await connectGitHub(harness, alice);
  cloneLocally(harness, () => hold);
  rpc = await openRpc(harness, (await pair(harness, alice)).token);
  bobRpc = await openRpc(harness, (await pair(harness, bob)).token);
});

afterAll(async () => {
  rpc?.close();
  bobRpc?.close();
  await harness?.close();
}, 60_000);

test("a repository has the key T3 gives the same remote on another machine", () => {
  const key = "github.com/octo/demo";
  for (const url of ["https://github.com/Octo/Demo.git", "https://github.com/octo/demo", "https://GitHub.com/octo/demo/"]) expect(repositoryKey(url)).toBe(key);
  for (const remote of ["git@github.com:octo/demo.git", "ssh://git@github.com/octo/demo.git", "https://user:secret@github.com/octo/demo.git?x=1"])
    expect(httpsRemote(remote)).toBe("https://github.com/octo/demo.git");
  expect(httpsRemote("file:///etc")).toBe("file:///etc");
  expect(repositoryIdentity("https://gitlab.com/team/sub/app.git", "/t3cloud/p/x")).toMatchObject({
    canonicalKey: "gitlab.com/team/sub/app", provider: "gitlab", owner: "team", name: "app", displayName: "team/sub/app",
  });
});

test("T3's Clone screen finds GitHub and a repository without a thread", async () => {
  const discovery = await rpc.call("server.discoverSourceControl", {});
  decodes("server.discoverSourceControl", discovery.exit!.value);
  expect(discovery.exit!.value).toMatchObject({ sourceControlProviders: [{ kind: "github", auth: { status: "authenticated", account: { value: "octo" } } }] });
  expect((await bobRpc.call("server.discoverSourceControl", {})).exit!.value).toMatchObject({ sourceControlProviders: [{ auth: { status: "unauthenticated" } }] });
  await bob.client.call(Ops.credentialsSet, { name: "GITHUB_TOKEN", value: "ghp_bob" });
  const withCredential = (await bobRpc.call("server.discoverSourceControl", {})).exit!.value;
  expect(JSON.stringify(withCredential)).not.toContain("ghp_bob");
  expect(withCredential).toMatchObject({ sourceControlProviders: [{ auth: { status: "authenticated", account: { _tag: "None" } } }] });
  await bob.client.call(Ops.credentialsDelete, { name: "GITHUB_TOKEN" });
  const found = await rpc.call("sourceControl.lookupRepository", { provider: "github", repository: "octo/demo" });
  expect(found.exit!.value).toEqual({ provider: "github", nameWithOwner: "octo/demo", url: "https://github.com/octo/demo", sshUrl: "git@github.com:octo/demo.git" });
  for (const input of [{ provider: "github", repository: "octo/none" }, { provider: "gitlab", repository: "octo/demo" }, { provider: "github", repository: "../user" }])
    expect(failureTag(await rpc.call("sourceControl.lookupRepository", input))).toBe("SourceControlRepositoryError");
  const browsed = await rpc.call("filesystem.browse", { partialPath: "~/" });
  expect(browsed.exit!.value).toEqual({ parentPath: "/t3cloud/p", entries: [] });
});

test("cloning makes an environment, under the project id T3 chose", async () => {
  const projectId = crypto.randomUUID();
  const reply = await start(projectId, { provider: "github", repository: "octo/demo" });
  expect(reply.exit).toMatchObject({ _tag: "Success", value: { projectId, cwd: `/t3cloud/p/${projectId}`, remoteUrl: "https://github.com/octo/demo.git" } });
  const [running] = await clones();
  decodes("subscribeProjectClones", [running]);
  expect(running).toMatchObject({ projectId, repository: { nameWithOwner: "octo/demo" } });
  await until(() => cloneOf(projectId), (clone) => clone?.phase === "done", 90_000);
  const project = (await projects()).find((candidate) => candidate.id === projectId)!;
  expect(project).toMatchObject({ title: "demo", repositoryIdentity: { canonicalKey: "github.com/octo/demo", provider: "github", owner: "octo", name: "demo" } });
  expect(await clones(bobRpc)).toEqual([]);

  const again = await start(crypto.randomUUID(), { remoteUrl: "git@github.com:Octo/demo.git" });
  expect(again.exit).toMatchObject({ _tag: "Success", value: { projectId } });
  const pasted = await until(() => cloneOf(projectId), (clone) => clone?.phase === "done" && clone.startedAt !== running!.startedAt);
  expect(pasted!.repository as object).toEqual({ provider: "github", nameWithOwner: "Octo/demo", url: "https://github.com/Octo/demo", sshUrl: "git@github.com:Octo/demo.git" });
  expect((await alice.client.call(Ops.environmentsList, {})).map(({ name }) => name).sort()).toEqual(["default", "demo"]);

  const taken = await start(projectId, { remoteUrl: "https://github.com/bob/other.git" }, bobRpc);
  expect(failureTag(taken)).toBe("SourceControlRepositoryError");
  expect((await bob.client.call(Ops.environmentsList, {})).map(({ name }) => name)).toEqual(["default"]);
  expect((await projects(bobRpc)).map(({ id }) => id)).not.toContain(projectId);
}, 120_000);

test("a clone can be cancelled and retried, only by who started it", async () => {
  let release = () => {};
  hold = new Promise((resolve) => (release = resolve));
  const projectId = crypto.randomUUID();
  expect((await start(projectId, { title: "demo", remoteUrl: "https://example.com/team/slow.git" })).exit?._tag).toBe("Success");
  for (const method of ["projectClone.cancel", "projectClone.retry"])
    expect((await bobRpc.call(method, { projectId })).exit?.value).toEqual({ applied: false });
  expect((await rpc.call("projectClone.retry", { projectId })).exit?.value).toEqual({ applied: false });
  expect((await rpc.call("projectClone.cancel", { projectId })).exit?.value).toEqual({ applied: true });
  expect(await cloneOf(projectId)).toMatchObject({ phase: "cancelled", error: null });
  release();
  expect((await rpc.call("projectClone.retry", { projectId })).exit?.value).toEqual({ applied: true });
  await until(() => cloneOf(projectId), (clone) => clone?.phase === "done");
  const environments = await alice.client.call(Ops.environmentsList, {});
  const environment = environments.find(({ name }) => name === "demo 2")!;
  const builds = await alice.client.call(Ops.buildsList, { environmentId: environment.id });
  expect(builds.map(({ status, error }) => ({ status, error }))).toEqual([
    { status: "ready", error: null }, { status: "failed", error: "The build was stopped." },
  ]);
}, 60_000);

test("cancelling a clone leaves alone a build it did not start", async () => {
  let release = () => {};
  hold = new Promise((resolve) => (release = resolve));
  const url = "https://example.com/team/shared.git";
  const environment = await alice.client.call(Ops.environmentsCreate, { name: "shared", repositories: [{ url }] });
  const projectId = (await projects()).find(({ repositoryIdentity }) => repositoryIdentity?.canonicalKey === "example.com/team/shared")!.id;
  expect((await start(crypto.randomUUID(), { remoteUrl: url })).exit).toMatchObject({ _tag: "Success", value: { projectId } });
  expect((await rpc.call("projectClone.cancel", { projectId })).exit?.value).toEqual({ applied: true });
  expect(await cloneOf(projectId)).toMatchObject({ phase: "cancelled" });
  release();
  const [build] = await until(() => alice.client.call(Ops.buildsList, { environmentId: environment.id }), ([latest]) => latest?.status === "ready" || latest?.status === "failed");
  expect(build).toMatchObject({ status: "ready", error: null });
}, 60_000);

test("a clone cancelled while its snapshot is taken does not become ready", async () => {
  const { provider } = harness.t3cloud.services;
  const snapshot = provider.snapshot.bind(provider);
  const deleteSnapshot = provider.deleteSnapshot.bind(provider);
  const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const taken: string[] = [];
  const deleted: string[] = [];
  provider.snapshot = async (account, sandbox) => {
    const id = await snapshot(account, sandbox);
    taken.push(id);
    reached.resolve();
    await released.promise;
    return id;
  };
  provider.deleteSnapshot = async (account, id) => {
    deleted.push(id);
    await deleteSnapshot(account, id);
  };
  try {
    const projectId = crypto.randomUUID();
    await start(projectId, { title: "late", remoteUrl: "https://example.com/team/late.git" });
    await reached.promise;
    expect((await rpc.call("projectClone.cancel", { projectId })).exit?.value).toEqual({ applied: true });
    released.resolve();
    const environment = (await alice.client.call(Ops.environmentsList, {})).find(({ name }) => name === "late")!;
    const [build] = await until(() => alice.client.call(Ops.buildsList, { environmentId: environment.id }), ([latest]) => latest?.status === "ready" || latest?.status === "failed");
    expect(build).toMatchObject({ status: "failed", error: "The build was stopped." });
    expect(deleted).toEqual(taken);
  } finally {
    released.resolve();
    Object.assign(provider, { snapshot, deleteSnapshot });
  }
}, 60_000);

test("a cancelled clone stops at once even when its sandbox leaves connections hanging", async () => {
  const { provider } = harness.t3cloud.services;
  const endpoint = provider.endpoint.bind(provider);
  const reached = Promise.withResolvers<void>();
  for (const { client } of [alice, bob])
    await until(() => client.call(Ops.environmentsList, {}), (all) => all.every(({ build }) => build?.status !== "queued" && build?.status !== "running"));
  provider.endpoint = () => {
    reached.resolve();
    return new Promise(() => undefined);
  };
  try {
    const projectId = crypto.randomUUID();
    await start(projectId, { title: "hanging", remoteUrl: "https://example.com/team/hanging.git" });
    await reached.promise;
    expect((await rpc.call("projectClone.cancel", { projectId })).exit?.value).toEqual({ applied: true });
    provider.endpoint = endpoint;
    expect((await rpc.call("projectClone.retry", { projectId }, 1, 5_000)).exit?.value).toEqual({ applied: true });
    await until(() => cloneOf(projectId), (clone) => clone?.phase === "done");
  } finally {
    provider.endpoint = endpoint;
  }
}, 60_000);

test("a clone t3cloud cannot make is refused before anything is created", async () => {
  const before = (await alice.client.call(Ops.environmentsList, {})).length;
  for (const input of [
    {},
    { remoteUrl: "file:///etc" },
    { remoteUrl: "http://github.com/octo/demo" },
    { remoteUrl: "https://github.com/octo/demo.git", subdirectory: "packages/a" },
    { provider: "github", repository: "octo/none" },
  ]) expect({ input, failure: failureTag(await start(crypto.randomUUID(), input)) }).toEqual({ input, failure: "SourceControlRepositoryError" });
  expect(failureTag(await start("../etc", { remoteUrl: "https://github.com/octo/demo.git" }))).toBe("SourceControlRepositoryError");
  expect(await alice.client.call(Ops.environmentsList, {})).toHaveLength(before);
});

test.each(["GITHUB_TOKEN", "GH_TOKEN"])("a pasted URL never gets the saved %s sent to another host", async (name) => {
  const before = (await bob.client.call(Ops.environmentsList, {})).length;
  await bob.client.call(Ops.credentialsSet, { name, value: "ghp_bob" });
  const refused = await start(crypto.randomUUID(), { remoteUrl: "https://git.example.com/team/app.git" }, bobRpc);
  expect(failureTag(refused)).toBe("SourceControlRepositoryError");
  expect(JSON.stringify(refused.exit)).toContain("git.example.com");
  expect(await bob.client.call(Ops.environmentsList, {})).toHaveLength(before);
  await bob.client.call(Ops.credentialsDelete, { name });
});

test("each environment with the same repository is a project of its own in T3, and the oldest joins the local copies", async () => {
  const carol = await harness.signUp("carol@example.com");
  const carolRpc = await openRpc(harness, (await pair(harness, carol)).token);
  const { fleet } = harness.t3cloud;
  const announced = spyOn(fleet.shells, "publish");
  const building = spyOn(fleet, "startBuildIfPossible").mockResolvedValue(null);
  try {
    const url = "https://github.com/octo/demo.git";
    const local = repositoryKey(url);
    const grouping = async () => (await projects(carolRpc)).flatMap(({ title, repositoryIdentity: found }) => {
      const identity = found as RepositoryIdentity | undefined;
      return identity ? [{ title, group: repositoryGroupingKeyOf(identity), name: repositoryGroupingDisplayNameOf(identity), repository: identity.canonicalKey }] : [];
    });
    const create = (name: string, repositories: { url: string; folder?: string }[]) => carol.client.call(Ops.environmentsCreate, { name, repositories });
    const first = await create("demo", [{ url }]);
    const alone = [{ title: "demo", group: local, name: "octo/demo", repository: local }];
    expect(await grouping()).toEqual(alone);

    const second = await create("demo-large", [{ url: "https://github.com/octo/demo" }]);
    const both = await create("both", [{ url, folder: "demo" }, { url: "https://github.com/octo/other.git", folder: "other" }]);
    const own = (environment: typeof first, title: string) => {
      const { id } = environment.repositories[0]!;
      return { title, group: `${local}#${id}`, name: title, repository: local };
    };
    const other = { title: "both / other", group: "github.com/octo/other", name: "octo/other", repository: "github.com/octo/other" };
    expect(await grouping()).toEqual([...alone, own(second, "demo-large"), own(both, "both / demo"), other]);
    const keys = (await grouping()).map(({ group }) => group);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(new URL(`https://${key}`).pathname).toMatch(/^\/octo\/(demo|other)$/);

    announced.mockClear();
    await carol.client.call(Ops.environmentsDelete, { id: first.id });
    expect(await grouping()).toEqual([{ ...alone[0]!, title: "demo-large" }, own(both, "both / demo"), other]);
    const last = announced.mock.calls.flatMap(([, ...items]) => items as unknown as { kind: string; project?: Project }[])
      .findLast(({ kind, project }) => kind === "project.updated" && project?.title === "demo-large");
    expect(repositoryGroupingKeyOf(last!.project!.repositoryIdentity as RepositoryIdentity)).toBe(local);
  } finally {
    announced.mockRestore();
    building.mockRestore();
    carolRpc.close();
  }
}, 60_000);
