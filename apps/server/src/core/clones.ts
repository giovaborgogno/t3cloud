import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { and, eq, inArray } from "drizzle-orm";
import { PROJECT_CLONE_ERROR_MAX_LENGTH, type ProjectCloneSnapshot, type ProjectCloneStartInput } from "@t3tools/contracts/projectClone";
import { SourceControlRepositoryError, type SourceControlRepositoryInfo } from "@t3tools/contracts/sourceControl";
import { errorText, folderFromUrl, githubName, normalizeRepositoryUrl, RepositoryUrl } from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import { MISSING_SANDBOX_KEY, type Fleet } from "./fleet.ts";
import { KeyedQueue } from "./keyed-queue.ts";
import { projectRootPath, projectsOf, resolveProject } from "./projects.ts";
import { httpsRemote, repositoryIdentity, repositoryKey, repositoryProvider } from "./repository-identity.ts";
import { ownerKey, type Actor, type Owner, type Services } from "./services.ts";
import type { UseCases } from "./usecases.ts";

type RepositoryInfo = typeof SourceControlRepositoryInfo.Encoded;
type Snapshot = typeof ProjectCloneSnapshot.Encoded;
type Phase = Snapshot["phase"];
export type StartInput = Omit<typeof ProjectCloneStartInput.Encoded, "createdAt" | "destinationPath">;

interface FollowedBuild {
  readonly id: string | null;
  readonly startedHere: boolean;
}

interface Tracked {
  snapshot: Snapshot;
  build: FollowedBuild;
}

const PROJECT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const KEEP_DONE_MS = 30_000;
const MAX_TRACKED = 50;
const BUILDING = "Building the environment";

function repositoryAt(url: string): RepositoryInfo {
  const { displayName, provider } = repositoryIdentity(url, "/");
  const { host } = new URL(url);
  return { provider: provider ?? "unknown", nameWithOwner: displayName, url: `https://${host}/${displayName}`, sshUrl: `git@${host}:${displayName}.git` };
}

const actorOf = (owner: Owner): Actor => ({ ...owner, role: "member", via: "t3" });

export function repositoryFailure(operation: string, detail: string, provider = "github") {
  return Schema.decodeUnknownSync(SourceControlRepositoryError)({ _tag: "SourceControlRepositoryError", provider, operation, detail });
}

export class ProjectClones {
  private readonly tracked = new Map<string, Map<string, Tracked>>();
  private readonly changes = Effect.runSync(PubSub.unbounded<string>());
  private readonly starts = new KeyedQueue();
  private sequence = 0;

  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
    private readonly usecases: UseCases,
  ) {}

  private of(owner: Owner) {
    const key = ownerKey(owner);
    let clones = this.tracked.get(key);
    if (!clones) this.tracked.set(key, (clones = new Map()));
    return clones;
  }

  list(owner: Owner) {
    return [...(this.tracked.get(ownerKey(owner))?.values() ?? [])].map(({ snapshot }) => snapshot);
  }

  subscribe(owner: Owner) {
    const key = ownerKey(owner);
    return Stream.unwrap(Effect.map(PubSub.subscribe(this.changes), (subscription) => Stream.concat(
      Stream.sync(() => this.list(owner)),
      Stream.fromSubscription(subscription).pipe(Stream.filter((changed) => changed === key), Stream.map(() => this.list(owner))),
    )));
  }

  private announce(owner: Owner) {
    Effect.runSync(PubSub.publish(this.changes, ownerKey(owner)));
  }

  private update(owner: Owner, entry: Tracked, values: Partial<Snapshot>) {
    if (this.of(owner).get(entry.snapshot.projectId) !== entry) return;
    entry.snapshot = { ...entry.snapshot, ...values, sequence: ++this.sequence };
    this.announce(owner);
  }

  private end(owner: Owner, entry: Tracked, phase: Exclude<Phase, "running">, error: string | null = null) {
    if (entry.snapshot.phase !== "running") return;
    this.update(owner, entry, { phase, error: error?.slice(0, PROJECT_CLONE_ERROR_MAX_LENGTH) ?? null, detail: null, endedAt: new Date().toISOString() });
    if (phase === "done") setTimeout(() => this.forget(owner, entry), KEEP_DONE_MS).unref();
  }

  private forget(owner: Owner, entry: Tracked) {
    const clones = this.tracked.get(ownerKey(owner));
    if (clones?.get(entry.snapshot.projectId) !== entry) return;
    clones.delete(entry.snapshot.projectId);
    if (!clones.size) this.tracked.delete(ownerKey(owner));
    this.announce(owner);
  }

  async lookup(owner: Owner, provider: string, repository: string): Promise<RepositoryInfo> {
    const fail = (detail: string) => repositoryFailure("lookupRepository", detail, provider);
    if (provider !== "github") throw fail("t3cloud looks up repositories on GitHub. For another host, paste the repository's https URL.");
    const name = githubName(httpsRemote(repository));
    if (!name) throw fail("Write the repository as owner/name.");
    const token = await this.fleet.github.tokenFor(owner).catch(() => null);
    const response = await this.fleet.github.send(`/repos/${name}`, token).catch(() => null);
    if (!response) throw fail("GitHub could not be reached.");
    if (!response.ok)
      throw fail(response.status === 404
        ? `GitHub has no repository ${name}, or your GitHub connection in t3cloud can't see it.`
        : `GitHub answered ${response.status}.`);
    const found = (await response.json()) as { full_name: string; html_url: string; ssh_url: string };
    return { provider: "github", nameWithOwner: found.full_name, url: found.html_url, sshUrl: found.ssh_url };
  }

  private async existingProject(owner: Owner, url: string) {
    const key = repositoryKey(url);
    const projects = await projectsOf(this.svc, owner.organizationId);
    return projects.find((project) => project.repositoryIdentity?.canonicalKey === key)?.id ?? null;
  }

  async start(owner: Owner, input: StartInput) {
    const fail = (detail: string) => repositoryFailure("cloneRepository", detail, input.provider ?? "unknown");
    if (!PROJECT_ID.test(input.projectId)) throw fail("That project id is not valid.");
    if (input.subdirectory) throw fail("t3cloud opens a repository at its root, not in one of its folders.");
    const repository = !input.remoteUrl && input.repository ? await this.lookup(owner, input.provider ?? "github", input.repository) : null;
    const remote = input.remoteUrl ? httpsRemote(input.remoteUrl) : repository ? `${repository.url}.git` : null;
    if (!remote) throw fail("Give a repository to clone.");
    if (!remote.startsWith("https://") || !Schema.is(RepositoryUrl)(remote)) throw fail("t3cloud clones repositories over https. Give the repository's https URL.");
    return this.starts.run(owner.organizationId, () => this.open(owner, input, normalizeRepositoryUrl(remote), repository));
  }

  private async open(owner: Owner, input: StartInput, url: string, repository: RepositoryInfo | null) {
    const existing = await this.existingProject(owner, url);
    const projectId = existing ?? input.projectId;
    let build: FollowedBuild;
    if (existing) build = await this.buildFor(owner, existing);
    else {
      await this.keepTokenAtGitHub(owner, url);
      const environment = await this.usecases
        .createEnvironmentForProject(actorOf(owner), projectId, { name: input.title || folderFromUrl(url), url })
        .catch((error) => {
          throw repositoryFailure("cloneRepository", errorText(error), repositoryProvider(url) ?? "unknown");
        });
      build = { id: environment.build?.id ?? null, startedHere: true };
    }
    this.track(owner, projectId, url, repository, build);
    return { projectId, cwd: projectRootPath(projectId), remoteUrl: url, repository };
  }

  private async keepTokenAtGitHub(owner: Owner, url: string) {
    const { host } = new URL(url);
    if (host === "github.com") return;
    const [token] = await this.svc.db
      .select({ name: schema.credential.name })
      .from(schema.credential)
      .where(and(eq(schema.credential.organizationId, owner.organizationId), inArray(schema.credential.name, ["GITHUB_TOKEN", "GH_TOKEN"])));
    if (token)
      throw repositoryFailure("cloneRepository", `Building this would offer your saved ${token.name} to ${host}. If you trust it, create the environment in t3cloud instead.`, repositoryProvider(url) ?? "unknown");
  }

  private async buildFor(owner: Owner, projectId: string): Promise<FollowedBuild> {
    const project = await resolveProject(this.svc, owner.organizationId, projectId);
    if (!project) return { id: null, startedHere: false };
    const environment = await this.usecases.environmentsGet(actorOf(owner), { id: project.environmentId });
    const latest = environment.build;
    if (environment.readyBuild) return { id: environment.readyBuild.id, startedHere: false };
    if (latest && (latest.status === "queued" || latest.status === "running")) {
      const followed = this.of(owner).get(projectId)?.build;
      return { id: latest.id, startedHere: followed?.id === latest.id && followed.startedHere };
    }
    const started = await this.fleet.startBuildIfPossible(owner.organizationId, project.environmentId, owner.userId);
    return { id: started?.id ?? null, startedHere: true };
  }

  private track(owner: Owner, projectId: string, url: string, repository: RepositoryInfo | null, build: FollowedBuild) {
    const clones = this.of(owner);
    if (clones.size >= MAX_TRACKED)
      for (const [id, { snapshot }] of clones) if (snapshot.phase !== "running") clones.delete(id);
    const previous = clones.get(projectId)?.snapshot.startedAt;
    const now = new Date().toISOString();
    const startedAt = previous && previous >= now ? new Date(Date.parse(previous) + 1).toISOString() : now;
    const entry: Tracked = {
      build,
      snapshot: {
        projectId, remoteUrl: url, destinationPath: projectRootPath(projectId), repository: repository ?? repositoryAt(url),
        phase: "running", stage: "receiving", percent: null, detail: BUILDING, error: null,
        startedAt, endedAt: null, sequence: ++this.sequence,
      },
    };
    clones.delete(projectId);
    clones.set(projectId, entry);
    this.announce(owner);
    void this.follow(owner, entry).catch((error) => this.end(owner, entry, "failed", errorText(error)));
  }

  private async follow(owner: Owner, entry: Tracked) {
    if (!entry.build.id) return this.end(owner, entry, "failed", MISSING_SANDBOX_KEY);
    await this.fleet.waitForBuild(entry.build.id);
    const [build] = await this.svc.db
      .select({ status: schema.build.status, error: schema.build.error })
      .from(schema.build)
      .where(eq(schema.build.id, entry.build.id));
    if (build?.status === "ready") return this.end(owner, entry, "done");
    this.end(owner, entry, "failed", build?.error ?? "The environment was deleted before it was built.");
  }

  async cancel(owner: Owner, projectId: string) {
    const entry = this.tracked.get(ownerKey(owner))?.get(projectId);
    if (!entry?.build.id || entry.snapshot.phase !== "running") return false;
    if (entry.build.startedHere && !(await this.fleet.stopBuild(entry.build.id))) return false;
    this.end(owner, entry, "cancelled");
    return true;
  }

  async retry(owner: Owner, projectId: string) {
    const entry = this.tracked.get(ownerKey(owner))?.get(projectId);
    if (!entry || (entry.snapshot.phase !== "failed" && entry.snapshot.phase !== "cancelled")) return false;
    if (entry.build.id && entry.build.startedHere) await this.fleet.waitForBuild(entry.build.id);
    const project = await resolveProject(this.svc, owner.organizationId, projectId);
    if (!project) {
      this.forget(owner, entry);
      return false;
    }
    this.track(owner, projectId, entry.snapshot.remoteUrl, entry.snapshot.repository, await this.buildFor(owner, projectId));
    return true;
  }
}
