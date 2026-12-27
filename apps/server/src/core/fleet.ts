import {
  DEFAULT_RESOURCES, describeSize, errorText, networkProblem, offeredSize, sameSize, SANDBOX_PROVIDERS, systemProblem, type SandboxProviderId,
} from "@t3cloud/contract";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, or, type SQL } from "drizzle-orm";
import { isLoopback, T3CloudError } from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import type { BuildSettings, SandboxHost } from "@t3cloud/db/schema";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { execOk, installScripts, launcherProfile, placeFiles } from "../sandbox/commands.ts";
import { accountFingerprint, LOCAL_ACCOUNT, SandboxCommandFailed, type SandboxAccount, type SandboxEndpoint } from "../sandbox/provider.ts";
import { T3_PORT } from "../sandbox/sdk/bridge.ts";
import { ignoreMissing, isNotFound, mayHaveMadeIt } from "../sandbox/sdk/errors.ts";
import { SANDBOX_USER } from "../sandbox/sdk/user.ts";
import { KILL_RATHER_THAN_STALL_AGENTS } from "../sandbox/out-of-memory.ts";
import { shellQuote } from "../sandbox/shell-quote.ts";
import { HAS_SCREENS, SCREEN_TOOLS } from "../sandbox/t3os.ts";
import { askT3, connectUpstream, untilT3Answers, type T3Client, type Upstream } from "../sandbox/upstream.ts";
import { purpose } from "../vault/vault.ts";
import { Conversations } from "./conversations.ts";
import { fastForwardCommand, fetchCommand, followsABranch, movedForward } from "./fresh-code.ts";
import { followGitIdentity, GitHub, type GitHubBinding } from "./github.ts";
import { KeyedQueue } from "./keyed-queue.ts";
import { isLimit, SandboxLimits, type Slot, type Spare } from "./limits.ts";
import { newMcpBinding, readMcpNames, syncMcp, type McpBinding } from "./mcp-sandbox.ts";
import { allServers } from "./mcp-servers.ts";
import { McpSignIns } from "./mcp-sign-in.ts";
import { PersonalProviders, type ClaudeBinding, type CodexBinding } from "./personal-providers.ts";
import { allowOut } from "./network.ts";
import { environmentFolders, publishProjects } from "./projects.ts";
import { toJson } from "./t3codec.ts";
import type { Services } from "./services.ts";
import { StartingThreads, type Launch } from "./starting-threads.ts";
import { storableShell, waitsForBackgroundWork, waitsForPerson, type ShellHub } from "./shell.ts";
import { threadToolsServer } from "../mcp/thread-token.ts";
import { forgetRelay, relayDir, setUpModels } from "../relay/sandbox.ts";
import { T3Settings, changesMcpServers, sandboxSettings } from "./t3settings.ts";
import { UsageLog } from "./usage.ts";

const SET_A_KEY = "Set one in Settings (or with `t3cloud account set-sandbox-key`).";
export const MISSING_SANDBOX_KEY = `This organization has no sandbox provider key. ${SET_A_KEY}`;
const GONE = "This thread’s sandbox is gone. You can read any saved messages. Start a new thread to continue working.";
const hostName = (host: SandboxHost) => (host === "local" ? "local" : SANDBOX_PROVIDERS[host].name);
const inAnotherAccount = (host: SandboxHost) =>
  `The current ${hostName(host)} API key does not reach this thread's sandbox, which was made with another key. Set a key of that ${hostName(host)} account to open the thread again.`;
const missingKeyFor = (provider: SandboxProviderId) => `This organization has no ${SANDBOX_PROVIDERS[provider].name} API key. ${SET_A_KEY}`;

export const failedForMissingKey = (error: string | null) => error?.endsWith(SET_A_KEY) ?? false;

const BUILD_STOPPED = "The build was stopped.";
const LAUNCHER_INSTANCES = { codex: "codex", claude: "claudeAgent" } as const;
type Launcher = [name: keyof typeof LAUNCHER_INSTANCES, path: string];
const KEEP_ALIVE_MS = 120_000;
const MAX_BUILD_LOG_CHARS = 5_000_000;
const LOG_LINE_COST = 100;
const PROVIDER_CHECKS = 10;
const SWEEP_MS = 5_000;
const ABANDONED_AFTER_MS = 10 * 60_000;
const LAUNCHES_MS = 75_000;
const LAUNCH_CHECK_MS = 100;
const RETRY_REMOVAL_MS = 60 * 60_000;
const PARALLEL_SANDBOXES = 8;
const ENDPOINT_RENEW_MS = 10 * 60_000;
const WARM_MS = 5 * 60_000;
const SETTLED_MS = 60_000;
const WARM_PROBE = "5 seconds";
const REACH_SECONDS = 2;
const RELAY_CHECKS = 3;
const FETCH_MS = 45_000;
const LISTED_WITHIN_MS = 10_000;
const SAVE_WHILE_WORKING_MS = 5 * 60_000;
const REBUILD_AFTER_MS = 24 * 60 * 60_000;
const THREAD_ID = /^(?!thread-import-)[A-Za-z0-9_-]{1,80}$/;
const IMPORTED_THREAD_ID = /^thread:import:[0-9a-f]{32}$/;

export interface BuildManifest {
  readonly providers: readonly unknown[];
  readonly repositories: ReadonlyArray<{ id: string; folder: string; branch: string | null; head: string | null }>;
  readonly relaysModels?: boolean;
}

export type ProviderStatus = {
  instanceId: string;
  installed: boolean;
  version: string | null;
  status: string;
  auth: { status: string };
  checkedAt: string;
  models: readonly unknown[];
};
type ThreadOwner = Pick<
  typeof schema.thread.$inferSelect,
  "id" | "organizationId" | "ownerUserId" | "environmentId" | "projectId" | "createdAt" | "shell"
>;
type Owner = { organizationId: string; userId: string };
type SandboxRow = typeof schema.sandbox.$inferSelect;
type BuildRow = typeof schema.build.$inferSelect;
type EnvironmentOwner = Owner & { environmentId: string };
type Placement = Pick<SandboxRow, "organizationId" | "sandboxProvider" | "accountFingerprint">;

type GitHubSession = { binding: GitHubBinding; userId: string; organizationId: string; ref: string; expiresAt: number };

interface Connected {
  readonly threadId: string;
  readonly sandboxId: string;
  readonly placement: Placement;
  readonly ref: string;
  readonly thread: ThreadOwner;
  readonly upstream: Upstream;
  readonly endpoint: SandboxEndpoint;
  readonly token: string;
  readonly codex: CodexBinding | null;
  readonly claude: ClaudeBinding;
  readonly github: GitHubSession | null;
  readonly mcp: McpBinding;
}

type SignIns = Pick<Connected, "github" | "codex" | "claude">;

interface Prepared extends Omit<Connected, "threadId" | "sandboxId" | "placement" | "thread"> {
  readonly row: SandboxRow;
  readonly account: SandboxAccount;
  readonly root: string;
  readonly binding: GitHubBinding | null;
  readonly codeMoved: boolean;
}

interface Warm {
  readonly organizationId: string;
  readonly environmentId: string;
  readonly inputs: string;
  readonly ready: Promise<Prepared | null>;
  readonly expiry: ReturnType<typeof setTimeout>;
  admitted: boolean;
  dropped: boolean;
}

const isWorking = ({ activeRun, waitsForPerson, backgroundWork }: Pick<Awake, "activeRun" | "waitsForPerson" | "backgroundWork">) =>
  (activeRun && !waitsForPerson) || backgroundWork;

const keepsProcessesAsleep = (host: SandboxHost) => host !== "local" && SANDBOX_PROVIDERS[host].sleep === "memory";

const isLater = (time: string, than: unknown) => typeof than !== "string" || Date.parse(time) > Date.parse(than);

const warmKey = ({ organizationId, userId }: Owner) => JSON.stringify([organizationId, userId]);

interface Awake extends Connected {
  providers: ProviderStatus[];
  lastActivity: number;
  lastKeepAlive: number;
  activeRun: boolean;
  backgroundWork: boolean;
  waitsForPerson: boolean;
  shell: Record<string, unknown> | null;
  stored: string | null;
  readonly listed: PromiseWithResolvers<void>;
  readonly innerThreads: Set<string>;
  unsaved: boolean;
  saving: Promise<void> | null;
  lastSave: number;
}

const AS_SANDBOX_USER_HOME = `if [ "$(id -u)" = 0 ] && id ${SANDBOX_USER} >/dev/null 2>&1; then export HOME=/home/${SANDBOX_USER}; fi;`;
const giveBackToSandboxUser = (path: string) =>
  `if [ "$(id -u)" = 0 ] && id ${SANDBOX_USER} >/dev/null 2>&1; then chown -R ${SANDBOX_USER}:${SANDBOX_USER} /home/${SANDBOX_USER} ${shellQuote(path)}; fi`;

async function inParallel<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  const queue = items.values();
  await Promise.all(Array.from({ length: PARALLEL_SANDBOXES }, async () => {
    for (const item of queue) await work(item);
  }));
}

export function allChecked(providers: readonly Record<string, unknown>[], enabled: readonly string[]) {
  return enabled.every((id) => {
    const found = providers.find((provider) => provider.instanceId === id);
    return found && (found.installed === true || found.status !== "warning");
  });
}

function stopProcess(argument: string) {
  const pattern = shellQuote(`[${argument[0]}]${argument.slice(1)}`);
  return `pkill -f -- ${pattern}; for _ in $(seq 50); do pgrep -f -- ${pattern} >/dev/null || exit 0; sleep 0.1; done; pkill -9 -f -- ${pattern}; sleep 0.2`;
}

export function maskSecrets(text: string, secrets: readonly string[]) {
  let masked = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length))
    if (secret.length >= 4) masked = masked.split(secret).join("••••••");
  return masked;
}

const threadFolder = (threadId: string) => (IMPORTED_THREAD_ID.test(threadId) ? threadId.replaceAll(":", "-") : threadId);

function threadRoot(root: string, threadId: string) {
  return `${root}/t/${threadFolder(threadId)}`;
}

export function cloneCommand(url: string, ref: string | null | undefined, target: string) {
  const clone = (branch: string) => `git clone -q ${branch}${shellQuote(url)} ${shellQuote(target)}`;
  if (!ref) return clone("");
  if (/^[0-9a-f]{7,40}$/i.test(ref)) return `${clone("")} && git -C ${shellQuote(target)} checkout -q ${shellQuote(ref)}`;
  return clone(`--branch ${shellQuote(ref)} `);
}

export function threadWorkspace(root: string, threadId: string) {
  return `${threadRoot(root, threadId)}/workspace`;
}

export function threadIdFromPath(path: string) {
  const folder = /\/t\/([A-Za-z0-9_-]{1,80})\/workspace(?:\/|$)/.exec(path)?.[1] ?? null;
  return folder && /^thread-import-[0-9a-f]{32}$/.test(folder) ? folder.replaceAll("-", ":") : folder;
}

const envFile = (values: Record<string, string>) =>
  Object.entries(values)
    .filter(([name]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    .map(([name, value]) => `export ${name}=${shellQuote(value)}\n`)
    .join("");

const githubScript = Bun.file(new URL("../sandbox/agents/github.mjs", import.meta.url)).text();

const gitCredentialScript = (hosts: readonly string[], hostToken: string) => `#!/bin/sh
[ "$1" = get ] || exit 0
while IFS='=' read -r field value; do
  case "$field" in
    protocol) protocol=$value ;;
    host) host=$value ;;
  esac
done
[ "$protocol" = https ] || exit 0
case "$host" in
  github.com) token="\${GITHUB_TOKEN:-$GH_TOKEN}" ;;
  ${hosts.map(shellQuote).join("|")})
    if [ -e ${shellQuote(hostToken)} ]; then token=$(cat ${shellQuote(hostToken)}); else token="\${GITHUB_TOKEN:-$GH_TOKEN}"; fi ;;
  *) exit 0 ;;
esac
[ -n "$token" ] && printf 'username=x-access-token\\npassword=%s\\n' "$token"
exit 0
`;

export function repositoryHosts(urls: readonly string[]) {
  const hosts = new Set(["github.com"]);
  for (const url of urls) {
    const host = URL.parse(url)?.host;
    if (url.startsWith("https://") && host && /^[A-Za-z0-9.-]+(?::\d+)?$/.test(host)) hosts.add(host.toLowerCase());
  }
  return [...hosts];
}

interface RunningBuild {
  readonly account: SandboxAccount;
  readonly done: Promise<void>;
  ref: string | null;
  stopped: boolean;
  snapshotTaken: boolean;
  readonly halted: PromiseWithResolvers<never>;
}

class SnapshotGone extends Error {}

const startFailed = (error: unknown) =>
  new T3CloudError("provider_error", `Starting the thread's sandbox failed: ${errorText(error)}`);

export interface ThreadShellUpdate extends Owner {
  readonly threadId: string;
  readonly shell: Record<string, unknown>;
}

export class Fleet {
  private readonly awake = new Map<string, Awake>();
  private readonly warm = new Map<string, Warm>();
  private readonly outdatedBuilds = new Set<string>();
  private readonly discarding = new Map<Promise<void>, Warm>();
  private readonly removals = new Set<Promise<void>>();
  private readonly launches = new Set<Promise<unknown>>();
  private stopping = false;
  private readonly transitions = new KeyedQueue();
  private readonly buildStarts = new KeyedQueue();
  private readonly builds = new Map<string, RunningBuild>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private readonly waiters = new Map<string, Set<(awake: boolean) => void>>();
  private readonly goneListeners = new Set<(threadId: string) => void>();

  onThreadGone(listener: (threadId: string) => void) {
    this.goneListeners.add(listener);
    return () => this.goneListeners.delete(listener);
  }

  private readonly shellListeners = new Set<(update: ThreadShellUpdate) => void>();

  onThreadShell(listener: (update: ThreadShellUpdate) => void) {
    this.shellListeners.add(listener);
    return () => this.shellListeners.delete(listener);
  }

  readonly providers: PersonalProviders;
  readonly github: GitHub;
  readonly settings: T3Settings;
  readonly conversations: Conversations;
  readonly mcp: McpSignIns;
  readonly usage: UsageLog;
  readonly limits: SandboxLimits;
  readonly starting: StartingThreads;

  constructor(
    private readonly svc: Services,
    readonly shells: ShellHub,
  ) {
    this.starting = new StartingThreads(shells);
    this.usage = new UsageLog(svc.db);
    this.limits = new SandboxLimits(svc.db, this.usage, (organizationId) => this.sparesOf(organizationId));
    this.settings = new T3Settings(svc);
    this.conversations = new Conversations(svc);
    this.mcp = new McpSignIns(svc, (owner) => void this.refreshMcp(owner));
    this.github = new GitHub(svc, (owner) => this.refreshGitHub(owner));
    this.providers = new PersonalProviders(svc, async (owner, accountsChanged) => {
      shells.configChanged(owner.organizationId, owner.userId);
      if (accountsChanged) await this.refreshPersonal(owner);
    });
  }

  async boot() {
    await this.failInterrupted(inArray(schema.build.status, ["queued", "running"]));
    const interrupted = inArray(schema.sandbox.state, ["awake", "starting"]);
    const builders = await this.svc.db
      .update(schema.sandbox)
      .set({ state: "deleting", lastActivityAt: new Date() })
      .where(and(interrupted, isNotNull(schema.sandbox.buildId)))
      .returning();
    const left = await this.svc.db.update(schema.sandbox).set({ lastActivityAt: new Date() })
      .where(and(interrupted, isNotNull(schema.sandbox.threadId), isNotNull(schema.sandbox.t3Token))).returning();
    void inParallel(builders, (row) => this.removeOrRetryLater(row));
    void inParallel(left, async ({ threadId }) => {
      if (threadId && !this.stopping)
        await this.rejoin(threadId).catch((error) => console.error("[t3cloud] could not rejoin a running sandbox, so t3cloud will try again", error));
    });
    this.timers = [this.sweepEvery(() => this.sweep()), this.sweepEvery(() => this.finishLeftovers())];
  }

  private sweepEvery(sweep: () => Promise<void>) {
    let sweeping = false;
    return setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      void sweep().catch((error) => console.error("[t3cloud] sweep", error)).finally(() => (sweeping = false));
    }, SWEEP_MS);
  }

  private failInterrupted(builds: SQL) {
    return this.svc.db
      .update(schema.build)
      .set({ status: "failed", error: "t3cloud restarted while this build ran", finishedAt: new Date() })
      .where(builds);
  }

  private async remove(row: SandboxRow) {
    await this.svc.db.update(schema.sandbox).set({ state: "deleting", lastActivityAt: new Date() }).where(eq(schema.sandbox.id, row.id));
    const account = await this.accountFor(row);
    const refs = row.providerRef ? [row.providerRef] : await this.unrecordedRefs(row.id, account);
    if (!refs.length && row.createdAt.getTime() > Date.now() - ABANDONED_AFTER_MS) return;
    for (const ref of refs) {
      if (this.madeWithAnotherKey(row, account) && (await this.svc.provider.state(account, ref)) === "gone")
        throw new Error(`the current ${hostName(row.sandboxProvider)} API key does not reach sandbox ${ref}, which was made with another key`);
      await this.svc.provider.kill(account, ref);
    }
    await this.usage.stopped(row.id);
    await this.svc.db.update(schema.sandbox).set({ state: "gone" }).where(eq(schema.sandbox.id, row.id));
  }

  private async unrecordedRefs(sandboxId: string, account: SandboxAccount) {
    const listed = await this.svc.provider.list(account);
    return listed.filter(({ metadata }) => metadata.t3cloudSandbox === sandboxId).map(({ ref }) => ref);
  }

  private async giveUpOn(row: SandboxRow, error: unknown) {
    if (row.providerRef || mayHaveMadeIt(error)) return this.removeInBackground(row);
    await this.svc.db.update(schema.sandbox).set({ state: "gone" }).where(eq(schema.sandbox.id, row.id));
  }

  private removeOrRetryLater(row: SandboxRow) {
    return this.remove(row).catch(async (error) => {
      console.error("[t3cloud] could not remove a sandbox, so t3cloud will try again", error);
      await this.usage.outOfReach(row.id);
    });
  }

  private removeInBackground(row: SandboxRow) {
    const work: Promise<void> = this.removeOrRetryLater(row).finally(() => this.removals.delete(work));
    this.removals.add(work);
  }

  private sparesOf(organizationId: string): Spare[] {
    const leaving = [...this.discarding].filter(([, warm]) => warm.admitted && warm.organizationId === organizationId);
    const prepared = [...this.warm].filter(([, warm]) => warm.admitted && warm.organizationId === organizationId);
    const settledBefore = Date.now() - SETTLED_MS;
    const idle = [...this.awake.values()]
      .filter((awake) => awake.thread.organizationId === organizationId && awake.lastActivity < settledBefore
        && !isWorking(awake) && !this.transitions.busy(awake.threadId))
      .sort((a, b) => a.lastActivity - b.lastActivity);
    return [
      ...leaving.map(([gone]) => ({ free: () => gone })),
      ...prepared.map(([key]) => ({ free: async () => this.discardWarm(key) })),
      ...idle.map(({ threadId }) => ({ free: () => this.sleep(threadId, "idle") })),
    ];
  }

  private async finishLeftovers() {
    const { state, threadId, buildId, providerRef, t3Token, lastActivityAt, createdAt } = schema.sandbox;
    const now = Date.now();
    const abandoned = new Date(now - ABANDONED_AFTER_MS);
    await this.forgetThreadsNeverStarted(abandoned);
    const left = await this.svc.db.select().from(schema.sandbox).where(or(
      and(inArray(state, ["awake", "starting"]), isNotNull(threadId), isNotNull(t3Token), lt(lastActivityAt, abandoned)),
      and(inArray(state, ["awake", "starting"]), isNull(threadId), isNull(buildId), lt(createdAt, abandoned)),
      and(eq(state, "deleting"), lt(lastActivityAt, new Date(now - RETRY_REMOVAL_MS))),
      and(eq(state, "deleting"), isNull(providerRef), lt(lastActivityAt, abandoned)),
    ));
    await inParallel(left, async (row) => {
      if (row.state === "deleting" || !row.threadId) return this.removeOrRetryLater(row);
      if (this.awake.has(row.threadId) || this.transitions.busy(row.threadId)) return;
      await this.svc.db.update(schema.sandbox).set({ lastActivityAt: new Date() }).where(eq(schema.sandbox.id, row.id));
      const { threadId } = row;
      await this.rejoin(threadId)
        .catch(() => this.sleep(threadId, "left"))
        .catch((error) => console.error("[t3cloud] could not pause a sandbox out of reach, so t3cloud will try again", error));
    });
  }

  private async forgetThreadsNeverStarted(before: Date) {
    const { thread, sandbox, conversation } = schema;
    const threads = await this.svc.db.select({ id: thread.id }).from(thread)
      .leftJoin(sandbox, eq(sandbox.threadId, thread.id))
      .leftJoin(conversation, eq(conversation.threadId, thread.id))
      .where(and(isNull(thread.shell), isNull(sandbox.t3Token), isNull(conversation.threadId), lt(thread.createdAt, before)));
    await inParallel(threads, async ({ id }) => {
      if (!this.transitions.busy(id)) await this.deleteThread(id);
    });
  }

  launching<T>(launch: Promise<T>): Promise<T> {
    const tracked = launch.then(() => undefined, () => undefined).finally(() => this.launches.delete(tracked));
    this.launches.add(tracked);
    return launch;
  }

  async finishLaunches(withinMs = LAUNCHES_MS) {
    this.stopping = true;
    if (!this.launches.size) return;
    for (const deadline = Date.now() + withinMs; this.launches.size && Date.now() < deadline;) await Bun.sleep(LAUNCH_CHECK_MS);
    await Bun.sleep(LAUNCH_CHECK_MS);
  }

  async stop() {
    this.stopping = true;
    for (const timer of this.timers) clearInterval(timer);
    for (const key of [...this.warm.keys()]) this.discardWarm(key);
    await this.providers.expire(true);
    await Promise.race([Promise.allSettled([...this.builds.values()].map(({ done }) => done)), Bun.sleep(15_000)]);
    await Promise.race([Promise.allSettled([...this.discarding.keys(), ...this.removals]), Bun.sleep(15_000)]);
    await this.usage.leave();
    for (const threadId of [...this.awake.keys()]) await this.detach(threadId);
  }

  private deploymentAccount(provider: SandboxHost = this.svc.config.sandboxProvider): SandboxAccount | null {
    if (provider === "local") return LOCAL_ACCOUNT;
    const { deploymentCredentials: { [provider]: credentials }, signup } = this.svc.config;
    return signup === "closed" && credentials ? { provider, credentials } : null;
  }

  private async ownAccounts(organizationId: string) {
    return this.svc.db.select().from(schema.sandboxAccount).where(eq(schema.sandboxAccount.organizationId, organizationId));
  }

  private async opened(row: typeof schema.sandboxAccount.$inferSelect): Promise<SandboxAccount> {
    const cipher = await this.svc.keys.cipher(row.organizationId);
    const opened = cipher.open(row.credentials, purpose.sandboxAccount);
    return { provider: row.provider, credentials: opened.startsWith("{") ? (JSON.parse(opened) as Record<string, string>) : { apiKey: opened } };
  }

  async account(organizationId: string, chosen: SandboxProviderId | null = null): Promise<SandboxAccount> {
    if (this.svc.config.sandboxProvider === "local") return LOCAL_ACCOUNT;
    const row = (await this.ownAccounts(organizationId)).find(({ active, provider }) => (chosen ? provider === chosen : active));
    if (row) return this.opened(row);
    const deployment = this.deploymentAccount();
    if (deployment && (!chosen || deployment.provider === chosen)) return deployment;
    throw new T3CloudError("sandbox_account_missing", chosen ? missingKeyFor(chosen) : MISSING_SANDBOX_KEY);
  }

  private async environmentAccount(organizationId: string, environmentId: string) {
    const [environment] = await this.svc.db.select({ chosen: schema.environment.sandboxProvider }).from(schema.environment).where(and(
      eq(schema.environment.id, environmentId), eq(schema.environment.organizationId, organizationId),
    ));
    if (!environment) throw new T3CloudError("not_found", "No such environment.");
    return this.account(organizationId, environment.chosen);
  }

  private async accountFor({ organizationId, sandboxProvider, accountFingerprint: madeWith }: Placement): Promise<SandboxAccount> {
    if (sandboxProvider === "local" || this.svc.config.sandboxProvider === "local") return LOCAL_ACCOUNT;
    const own = (await this.ownAccounts(organizationId)).find(({ provider }) => provider === sandboxProvider);
    const reachable = [own ? await this.opened(own) : null, this.deploymentAccount(sandboxProvider)].filter((account) => account !== null);
    const account = reachable.find((candidate) => accountFingerprint(candidate) === madeWith) ?? reachable[0];
    if (!account) throw new T3CloudError("sandbox_account_missing", missingKeyFor(sandboxProvider));
    return account;
  }

  async currentFingerprint(organizationId: string, sandboxProvider: SandboxProviderId) {
    const account = await this.accountFor({ organizationId, sandboxProvider, accountFingerprint: null }).catch(() => null);
    return account && accountFingerprint(account);
  }

  deploymentProvider() {
    const deployment = this.deploymentAccount();
    return deployment && deployment.provider !== "local" ? deployment.provider : null;
  }

  async sandboxAccounts(organizationId: string) {
    const own = await this.ownAccounts(organizationId);
    const deployment = this.deploymentAccount();
    const fromDeployment = this.deploymentProvider();
    const chosen = own.find(({ active }) => active)?.provider ?? null;
    return {
      active: chosen ?? fromDeployment,
      source: chosen ? ("organization" as const) : deployment ? ("deployment" as const) : null,
      configured: new Set<SandboxProviderId>([...own.map(({ provider }) => provider), ...(fromDeployment ? [fromDeployment] : [])]),
    };
  }

  async sandboxLimits(organizationId: string, chosen: SandboxProviderId | null = null) {
    try {
      return await this.svc.provider.limits(await this.account(organizationId, chosen));
    } catch (error) {
      if (!(error instanceof T3CloudError && error.code === "sandbox_account_missing"))
        console.error("[t3cloud] could not read the sandbox account's limits", error);
      return null;
    }
  }

  private async sandboxEnv(organizationId: string, settings: BuildSettings, environmentId: string, secrets: string[] = [], fromOrganization = new Set<string>()) {
    const [cipher, credentials, variables] = await Promise.all([
      this.svc.keys.cipher(organizationId),
      this.svc.db.select().from(schema.credential).where(eq(schema.credential.organizationId, organizationId)),
      this.svc.db.select().from(schema.environmentVariable).where(eq(schema.environmentVariable.environmentId, environmentId)),
    ]);
    const values: Record<string, string> = {};
    for (const credential of credentials) {
      values[credential.name] = cipher.open(credential.value, purpose.credential(credential.name));
      secrets.push(values[credential.name]!);
      fromOrganization.add(credential.name);
    }
    const current = new Map(variables.map((variable) => [variable.name, variable]));
    for (const variable of settings.variables) {
      const stored = current.get(variable.name);
      if (!stored) continue;
      fromOrganization.delete(variable.name);
      values[variable.name] = stored.secret
        ? cipher.open(stored.value, purpose.variable(environmentId, variable.name))
        : stored.value;
      if (stored.secret) secrets.push(values[variable.name]!);
    }
    values.T3CLOUD = "1";
    values.GIT_TERMINAL_PROMPT = "0";
    return values;
  }

  private async resourcesFor(account: SandboxAccount, settings: BuildSettings, log: (line: string) => void) {
    const wanted = settings.resources ?? DEFAULT_RESOURCES;
    if (account.provider === "local") return wanted;
    const refusal = networkProblem(account.provider, settings.network) ?? systemProblem(account.provider, settings.system ?? "linux");
    if (refusal) throw new T3CloudError("invalid_input", refusal);
    const limits = await this.svc.provider.limits(account).catch(() => null);
    const offered = offeredSize(account.provider, limits, wanted);
    if (!sameSize(offered, wanted))
      log(`${SANDBOX_PROVIDERS[account.provider].name} does not offer ${describeSize(wanted)} to this account, so this build uses ${describeSize(offered)}`);
    return offered;
  }

  private serverHost() {
    const { hostname } = new URL(this.svc.config.publicUrl);
    return isLoopback(this.svc.config.publicUrl) || isIP(hostname.replace(/^\[|\]$/g, "")) ? [] : [hostname];
  }

  private networkFor(settings: BuildSettings) {
    const network = { ...settings.network, hosts: [...settings.network.hosts, ...this.serverHost()] };
    return {
      allowOut: allowOut(
        network,
        settings.providers.enabled,
        settings.repositories.map((repository) => repository.url),
      ),
    };
  }

  startBuild(organizationId: string, environmentId: string, userId: string | null) {
    return this.buildStarts.run(environmentId, () => this.createBuild(organizationId, environmentId, userId));
  }

  private async recipe(organizationId: string, environmentId: string): Promise<BuildSettings> {
    const environment = await this.svc.db.query.environment.findFirst({
      where: { id: environmentId, organizationId },
      with: { repositories: { orderBy: { position: "asc" } }, variables: { orderBy: { name: "asc" } } },
    });
    if (!environment) throw new T3CloudError("not_found", "No such environment.");
    return {
      name: environment.name,
      setupScript: environment.setupScript,
      system: environment.system,
      network: environment.network,
      providers: environment.providers,
      resources: environment.resources,
      repositories: environment.repositories.map((repository) => ({
        id: repository.id,
        url: repository.url,
        ref: repository.ref,
        folder: repository.folder,
      })),
      variables: environment.variables.map((variable) => ({
        name: variable.name,
        value: variable.secret ? null : variable.value,
        secret: variable.secret,
      })),
    };
  }

  private async createBuild(organizationId: string, environmentId: string, userId: string | null) {
    const account = await this.environmentAccount(organizationId, environmentId);
    const unfinished = and(eq(schema.build.environmentId, environmentId), inArray(schema.build.status, ["queued", "running"]))!;
    const listed = await this.svc.db.select().from(schema.build).where(unfinished);
    const running = listed.find(({ id }) => this.builds.has(id));
    if (listed.length && !running) await this.failInterrupted(unfinished);
    const settings = await this.recipe(organizationId, environmentId);
    if (running) {
      if (running.sandboxProvider !== account.provider || !isDeepStrictEqual(running.settings, settings)) this.buildAgainAfter(running, userId);
      return running;
    }
    const slot = await this.limits.admit(organizationId, { mayMakeRoom: true });
    const build = await this.insertBuild({ organizationId, environmentId, settings, startedBy: userId }, account).catch((error) => {
      slot.release();
      throw error;
    });
    const { promise: done, resolve } = Promise.withResolvers<void>();
    const halted = Promise.withResolvers<never>();
    halted.promise.catch(() => undefined);
    const progress: RunningBuild = { account, done, ref: null, stopped: false, snapshotTaken: false, halted };
    this.builds.set(build.id, progress);
    void this.runBuild(build, progress, slot)
      .catch((error) => console.error(`[t3cloud] build ${build.id} could not record its result`, error))
      .finally(() => {
        slot.release();
        this.builds.delete(build.id);
        resolve();
      });
    return build;
  }

  private async insertBuild(
    values: Omit<typeof schema.build.$inferInsert, "number" | "sandboxProvider" | "accountFingerprint" | "t3Version">, account: SandboxAccount,
  ) {
    const [last] = await this.svc.db
      .select({ number: schema.build.number })
      .from(schema.build)
      .where(eq(schema.build.environmentId, values.environmentId))
      .orderBy(desc(schema.build.number))
      .limit(1);
    const [created] = await this.svc.db
      .insert(schema.build)
      .values({
        ...values,
        number: (last?.number ?? 0) + 1,
        sandboxProvider: account.provider,
        accountFingerprint: accountFingerprint(account),
        t3Version: this.svc.config.t3Version,
      })
      .returning();
    return created!;
  }

  private async recordRefusedBuild(organizationId: string, environmentId: string, userId: string | null, refusal: T3CloudError) {
    const [account, settings] = await Promise.all([this.environmentAccount(organizationId, environmentId), this.recipe(organizationId, environmentId)]);
    return this.insertBuild({
      organizationId, environmentId, settings, startedBy: userId, status: "failed", error: refusal.message, finishedAt: new Date(),
    }, account);
  }

  private async isUpToDate({ organizationId, environmentId, sandboxProvider, settings }: BuildRow) {
    const [account, current] = await Promise.all([this.environmentAccount(organizationId, environmentId), this.recipe(organizationId, environmentId)]);
    return account.provider === sandboxProvider && isDeepStrictEqual(settings, current);
  }

  private buildAgainAfter(running: BuildRow, userId: string | null) {
    if (this.outdatedBuilds.has(running.id)) return;
    this.outdatedBuilds.add(running.id);
    void this.waitForBuild(running.id)
      .then(async () => {
        if (this.stopping || (await this.isUpToDate(running))) return;
        await this.startBuildIfPossible(running.organizationId, running.environmentId, userId);
      })
      .catch((error) => console.error("[t3cloud] could not build an environment that changed during its build", error))
      .finally(() => this.outdatedBuilds.delete(running.id));
  }

  startBuildIfPossible(organizationId: string, environmentId: string, userId: string | null) {
    return this.buildStarts.run(environmentId, () => this.createBuild(organizationId, environmentId, userId).catch((error) => {
      if (error instanceof T3CloudError && error.code === "sandbox_account_missing") return null;
      if (isLimit(error)) return this.recordRefusedBuild(organizationId, environmentId, userId, error);
      throw error;
    }));
  }

  waitForBuild(buildId: string) {
    return this.builds.get(buildId)?.done ?? Promise.resolve();
  }

  async stopBuild(buildId: string) {
    const running = this.builds.get(buildId);
    if (!running || running.snapshotTaken) return false;
    running.stopped = true;
    running.halted.reject(new T3CloudError("conflict", BUILD_STOPPED));
    if (running.ref) await this.svc.provider.kill(running.account, running.ref).catch(() => undefined);
    return true;
  }

  private throwIfStopped({ stopped }: RunningBuild) {
    if (stopped) throw new T3CloudError("conflict", BUILD_STOPPED);
  }

  private async log(buildId: string, text: string) {
    const lines = text.replace(/\r/g, "").split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (!lines.length) return;
    await this.svc.db.insert(schema.buildLog).values(lines.map((line) => ({ buildId, text: line.slice(0, 4000) })));
  }

  private async runBuild(build: typeof schema.build.$inferSelect, running: RunningBuild, slot: Slot) {
    const { account } = running;
    const provider = this.svc.provider;
    let settings = build.settings;
    let sandbox: SandboxRow | null = null;
    const unlessStopped = <T>(work: Promise<T>) => Promise.race([work, running.halted.promise]);
    let pending = Promise.resolve();
    const secrets: string[] = [];
    let logged = 0;
    const log = (text: string) => {
      const full = logged > MAX_BUILD_LOG_CHARS;
      logged += text.length + LOG_LINE_COST * (text.split("\n").length - 1);
      if (full) return;
      const masked = logged > MAX_BUILD_LOG_CHARS ? "The build printed too much, so the rest of its log isn't saved." : maskSecrets(text, secrets);
      pending = pending.then(() => this.log(build.id, masked)).catch(() => undefined);
    };
    const finish = async (values: Partial<typeof schema.build.$inferInsert>) => {
      await pending;
      await this.svc.db
        .update(schema.build)
        .set({ ...values, finishedAt: new Date() })
        .where(eq(schema.build.id, build.id));
    };
    try {
      await this.svc.db
        .update(schema.build)
        .set({ status: "running", startedAt: new Date() })
        .where(eq(schema.build.id, build.id));
      const resources = await this.resourcesFor(account, settings, log);
      settings = { ...settings, resources };
      const system = settings.system ?? "linux";
      if (system !== "linux" && account.provider === "local")
        log(`Local sandboxes run on this machine as it is, so t3cloud doesn't set up ${system}`);
      const plan = async () => {
        const id = crypto.randomUUID();
        slot.sandboxIds.add(id);
        const [row] = await this.svc.db
          .insert(schema.sandbox)
          .values({
            id,
            organizationId: build.organizationId,
            buildId: build.id,
            sandboxProvider: account.provider,
            accountFingerprint: accountFingerprint(account),
            root: "",
            state: "starting",
          })
          .returning();
        const planned = {
          row: row!,
          labels: { t3cloudSandbox: id, t3cloudOrganization: build.organizationId },
          made: async (providerRef: string) => {
            const [made] = await this.svc.db
              .update(schema.sandbox)
              .set({ providerRef, root: provider.root(account, providerRef), state: "awake" })
              .where(and(eq(schema.sandbox.id, id), eq(schema.sandbox.state, "starting")))
              .returning();
            if (!made) throw new Error("t3cloud restarted while the provider made this sandbox");
            planned.row = made;
            await this.usage.started({
              sandboxId: id, organizationId: build.organizationId, userId: build.startedBy, environmentId: build.environmentId,
              threadId: null, kind: "build", sandboxProvider: account.provider, resources,
            });
            return made;
          },
        };
        return planned;
      };
      const prepare = async () => {
        const builders: Awaited<ReturnType<typeof plan>>[] = [];
        const planBuilder = async () => {
          const builder = await plan();
          builders.push(builder);
          return builder;
        };
        try {
          const name = await provider.prepare(account, this.svc.config.imageBase, this.svc.config.t3Version, resources, system, log, planBuilder);
          for (const { row } of builders) this.removeInBackground(row);
          return name;
        } catch (error) {
          for (const { row } of builders) await this.giveUpOn(row, error);
          throw error;
        }
      };
      const start = async (template: string) => {
        const planned = await plan();
        try {
          return await planned.made(await provider.create(account, {
            source: { kind: "template", name: template },
            resources,
            metadata: { t3cloud: "build", t3cloudBuild: build.id, ...planned.labels },
            network: this.networkFor(settings),
          }));
        } catch (error) {
          await this.giveUpOn(planned.row, error);
          throw error;
        }
      };
      const template = await unlessStopped(prepare());
      await this.svc.db.update(schema.build).set({ templateRef: template, settings }).where(eq(schema.build.id, build.id));
      log(`Starting a sandbox for build #${build.number}`);
      sandbox = await start(template).catch(async (error) => {
        if (!isNotFound(error)) throw error;
        log("The sandbox image is gone from the provider, so t3cloud makes it again");
        return start(await unlessStopped(prepare()));
      });
      const ref = sandbox.providerRef!;
      running.ref = ref;
      this.throwIfStopped(running);
      const { root } = sandbox;
      const workspace = `${root}/build/workspace`;
      const relaysModels = await unlessStopped(this.reachesServer(account, ref, RELAY_CHECKS));
      const fromOrganization = new Set<string>();
      const models = await setUpModels(this.svc, account, {
        id: sandbox.id, organizationId: build.organizationId, ref, ownClaude: false, fromOrganization,
        env: await this.sandboxEnv(build.organizationId, settings, build.environmentId, secrets, fromOrganization),
        reaches: async () => relaysModels,
      });
      const { env } = models;
      if (models.token) secrets.push(models.token);
      if (models.unrelayed) log(`The build sandbox received model API keys directly because it could not reach t3cloud at ${this.svc.config.publicUrl}`);
      const github = build.startedBy
        ? await this.github.build({ organizationId: build.organizationId, userId: build.startedBy }, settings, secrets).catch((error) => {
            log(`GitHub access is unavailable, so the build uses the organization's credentials: ${errorText(error)}`);
            return null;
          })
        : null;
      const githubDir = root + "/build-github";
      const hostToken = githubDir + "/host-token";
      if (github) {
        const organizationToken = env.GITHUB_TOKEN ?? env.GH_TOKEN ?? "";
        delete env.GITHUB_TOKEN;
        delete env.GH_TOKEN;
        if (github.token) env.GITHUB_TOKEN = github.token;
        await installScripts(provider, account, ref, githubDir, github.tokens ? { credential: await githubScript } : {}, {
          files: [
            { path: hostToken, content: organizationToken, mode: 0o600 },
            ...(github.tokens ? [{ path: githubDir + "/tokens", content: JSON.stringify(github.tokens), mode: 0o600 }] : []),
          ],
        });
      }
      const githubTokens = github?.tokens;
      const hosts = repositoryHosts(settings.repositories.map((repository) => repository.url));
      await Promise.all([
        provider.writeFile(account, ref, `${root}/env`, envFile(env) + models.profile),
        provider.writeFile(account, ref, `${root}/git-credential`, gitCredentialScript(hosts, hostToken)),
      ]);
      const gitCredential = shellQuote(root + "/git-credential");
      const run = (label: string, command: string, timeoutMs?: number, asRoot = false) => {
        log(`$ ${label}`);
        return unlessStopped(execOk(provider, account, ref, label, `. ${root}/env && ${command}`, { timeoutMs, onOutput: log, root: asRoot }));
      };
      await run(
        "prepare",
        [
          `chmod +x ${root}/git-credential`,
          ...(githubTokens
            ? [
                "git config --global credential.https://github.com.useHttpPath true",
                `git config --global credential.helper ${shellQuote(githubDir + "/credential")}`,
                `git config --global --add credential.helper ${gitCredential}`,
              ]
            : [`git config --global credential.helper ${gitCredential}`]),
          `git config --global init.defaultBranch main`,
          `git config --global user.name ${shellQuote("t3cloud")}`,
          `git config --global user.email ${shellQuote("t3cloud@localhost")}`,
          `mkdir -p ${workspace}`,
        ].join(" && "),
      );
      if (settings.repositories.length === 0) {
        await run("git init workspace", `mkdir -p ${workspace}/workspace && cd ${workspace}/workspace && git init -q`);
      }
      for (const repository of settings.repositories) {
        const target = `${workspace}/${repository.folder}`;
        await run(
          `git clone ${repository.url}${repository.ref ? ` (${repository.ref})` : ""}`,
          cloneCommand(repository.url, repository.ref, target),
          15 * 60_000,
        );
      }
      if (settings.setupScript.trim()) {
        await provider.writeFile(account, ref, `${root}/setup.sh`, settings.setupScript);
        await run("setup script", `${AS_SANDBOX_USER_HOME} cd ${workspace} && bash ${root}/setup.sh`, 30 * 60_000, true);
        await run("hand the workspace back", giveBackToSandboxUser(`${root}/build`), undefined, true);
      }
      log("Reading what T3 Code needs from this build");
      const manifest = await unlessStopped(this.captureManifest(account, ref, root, settings, build.environmentId, workspace));
      await run(
        "clean up",
        `${forgetRelay(root)}; rm -rf ${root}/home ${root}/t3.log ${root}/build-github && rm -f ${root}/env ${root}/setup.sh && git config --global --replace-all credential.helper ${gitCredential}`,
      );
      this.throwIfStopped(running);
      log("Taking a snapshot");
      const snapshotRef = await provider.snapshot(account, ref);
      if (running.stopped) await provider.deleteSnapshot(account, snapshotRef).catch(() => undefined);
      this.throwIfStopped(running);
      running.snapshotTaken = true;
      this.removeInBackground(sandbox);
      sandbox = null;
      log("Build ready");
      await finish({ status: "ready", snapshotRef, manifest: { ...manifest, relaysModels } });
    } catch (error) {
      const message = running.stopped
        ? BUILD_STOPPED
        : error instanceof SandboxCommandFailed
          ? `${error.command} failed with exit code ${error.result.exitCode}`
          : errorText(error);
      log(`Build failed: ${message}`);
      await finish({ status: "failed", error: message.slice(0, 4000) });
      if (sandbox) await this.removeOrRetryLater(sandbox);
      return;
    }
    await Promise.all([
      this.retireOldBuilds(build.environmentId, build.id),
      publishProjects(this.svc, this.shells, build.organizationId),
    ]).catch((error) => console.error("[t3cloud] a ready build could not tidy up after itself", error));
  }

  private async retireOldBuilds(environmentId: string, keepId: string) {
    const old = await this.svc.db
      .select()
      .from(schema.build)
      .where(
        and(
          eq(schema.build.environmentId, environmentId),
          ne(schema.build.id, keepId),
          isNotNull(schema.build.snapshotRef),
        ),
      );
    if (!old.length) return;
    const used = await this.svc.db
      .selectDistinct({ buildId: schema.thread.buildId })
      .from(schema.thread)
      .where(inArray(schema.thread.buildId, old.map((build) => build.id)));
    const inUse = new Set(used.map((row) => row.buildId));
    for (const build of old) {
      if (inUse.has(build.id)) continue;
      await this.deleteSnapshot(build);
      await this.svc.db.update(schema.build).set({ snapshotRef: null }).where(eq(schema.build.id, build.id));
    }
  }

  private async deleteSnapshot({ snapshotRef, ...placement }: Placement & Pick<typeof schema.build.$inferSelect, "snapshotRef">) {
    const account = snapshotRef && (await this.accountFor(placement).catch(() => null));
    if (account) await this.svc.provider.deleteSnapshot(account, snapshotRef).catch(() => undefined);
  }

  private ownedBy(owner: Owner) {
    return [...this.awake.values()].filter(({ thread }) =>
      thread.organizationId === owner.organizationId && thread.ownerUserId === owner.userId);
  }

  private async refreshOwned(owner: Owner, refresh: (awake: Awake, account: SandboxAccount) => Promise<void>) {
    const threads = this.ownedBy(owner);
    if (!threads.length) return;
    const results = await Promise.allSettled(threads.map((awake) => this.serialize(awake.threadId, async () => {
      if (this.awake.get(awake.threadId) !== awake) return;
      await refresh(awake, await this.accountFor(awake.placement));
    })));
    for (const result of results) if (result.status === "rejected") console.error("[t3cloud] could not refresh a thread's sign-ins", result.reason);
  }

  private async refreshSignIns(owner: Owner, refresh: (signIns: SignIns, account: SandboxAccount) => Promise<void>) {
    const warm = this.warm.get(warmKey(owner));
    void warm?.ready.then((prepared) => prepared && refresh(prepared, prepared.account)).catch((error) =>
      console.error("[t3cloud] could not refresh the sign-ins of a sandbox prepared ahead", error));
    await this.refreshOwned(owner, refresh);
  }

  async refreshGitHub(owner: Owner) {
    await this.refreshSignIns(owner, async ({ github }, account) => {
      if (!github) return;
      github.expiresAt = 0;
      await this.updateGitHub(github, account);
    });
  }

  private async refreshPersonal(owner: Owner) {
    await this.refreshSignIns(owner, async ({ codex, claude }, account) => {
      if (codex) {
        codex.expiresAt = 0;
        await this.providers.update(codex, account);
      }
      claude.expiresAt = 0;
      await this.providers.updateClaude(claude, account);
    });
  }

  async refreshMcp(owner: Owner) {
    const settings = await this.settings.read(owner);
    await this.refreshOwned(owner, (awake, account) => this.syncMcp(awake.upstream, awake.thread, settings, awake, account));
  }

  private syncMcp(upstream: Upstream, thread: ThreadOwner, settings: ServerSettings, { ref, mcp }: Pick<Connected, "ref" | "mcp">, account: SandboxAccount) {
    const provider = this.svc.provider;
    return syncMcp(this.mcp, { organizationId: thread.organizationId, userId: thread.ownerUserId }, settings, thread.projectId, mcp, [
      ...(mcp.reachesServer ? [threadToolsServer(this.svc, thread.id)] : []),
      ...(mcp.hasScreens ? [SCREEN_TOOLS] : []),
    ], {
      provider, account, ref, root: provider.root(account, ref), push: (patch) => this.pushSettings(upstream, patch),
    });
  }

  private pushSettings(upstream: Upstream, patch: ServerSettingsPatch) {
    return Effect.runPromise((upstream.client["server.updateSettings"]!({ patch }) as Effect.Effect<unknown>).pipe(Effect.timeout("15 seconds")));
  }

  private async updateGitHub(session: GitHubSession, account: SandboxAccount, install = false) {
    if (session.expiresAt > Date.now() + 10 * 60_000) return;
    const lease = await this.github.lease(session, session.binding).catch((error) => {
      console.error("[t3cloud] could not renew GitHub access for a thread", error);
      return null;
    });
    const provider = this.svc.provider;
    const dir = provider.root(account, session.ref) + "/github";
    const tokens = { path: dir + "/tokens", content: JSON.stringify(lease?.tokens ?? {}), mode: 0o600 };
    if (install) {
      const commands = [
        "cd " + shellQuote(dir), "ln -sf gh credential",
        "git config --global credential.helper " + shellQuote(dir + "/credential"),
        "git config --global credential.https://github.com.useHttpPath true",
      ];
      if (account.provider !== "local") commands.push("sudo -n ln -sf " + shellQuote(dir + "/gh") + " /usr/local/bin/gh");
      if (lease?.user) commands.push(
        "git config --global user.name " + shellQuote(lease.user.login),
        "git config --global user.email " + shellQuote(lease.user.id + "+" + lease.user.login + "@users.noreply.github.com"),
      );
      await installScripts(provider, account, session.ref, dir, { gh: await githubScript }, { files: [tokens], then: commands.join(" && ") });
    } else if (lease) await placeFiles(provider, account, session.ref, "renew GitHub access", {
      folders: [dir], files: [tokens], ...(lease.user && lease.reconnected ? { then: followGitIdentity(lease.user) } : {}),
    });
    session.expiresAt = lease?.expiresAt ?? 0;
  }

  private async startT3(account: SandboxAccount, ref: string, root: string, cwd: string) {
    const provider = this.svc.provider;
    await provider.spawn(
      account,
      ref,
      `bash -c ${shellQuote(
        `{ ${KILL_RATHER_THAN_STALL_AGENTS}; } >>${root}/t3.log 2>&1; { [ ! -f ${root}/env ] || . ${root}/env; }; cd ${cwd} && exec t3 serve --host "\${T3CLOUD_T3_HOST:-0.0.0.0}" --port "\${T3CLOUD_T3_PORT:-${T3_PORT}}" --base-dir ${root}/home --no-browser >>${root}/t3.log 2>&1`,
      )}`,
    );
    const endpoint = await provider.endpoint(account, ref, T3_PORT);
    await untilT3Answers(endpoint);
    return endpoint;
  }

  private async installed(account: SandboxAccount, ref: string, root: string) {
    const names = Object.keys(LAUNCHER_INSTANCES);
    const result = await this.svc.provider.exec(account, ref,
      `for name in ${names.join(" ")}; do for path in ${shellQuote(root + "/agents")}/$name ${shellQuote(relayDir(root))}/$name; do [ ! -x "$path" ] || { echo "$name $path"; break; }; done; done; echo --; ${HAS_SCREENS} && echo yes; echo --; ${readMcpNames(root)}`);
    const [launchers = "", screens = "", servers = ""] = result.stdout.split("--\n");
    return {
      launchers: launchers.split("\n").map((line) => line.split(" ")).filter((found): found is Launcher => found[0]! in LAUNCHER_INSTANCES),
      hasScreens: account.provider !== "local" && screens.trim() === "yes",
      names: servers.split("\n"),
    };
  }

  private async configureProviders(upstream: Upstream, launchers: readonly Launcher[], enabled: readonly string[]) {
    try {
      const settings = await Effect.runPromise(
        (upstream.client["server.getSettings"]!({}) as Effect.Effect<{
          providerInstances: Record<string, { enabled?: boolean; config?: { binaryPath?: string } } | undefined>;
        }>).pipe(Effect.timeout("10 seconds")),
      );
      const binaries = new Map<string, string>(launchers.map(([launcher, path]) => [LAUNCHER_INSTANCES[launcher], path]));
      for (const instanceId of new Set([...enabled, ...binaries.keys()])) {
        const binaryPath = binaries.get(instanceId);
        const current = settings.providerInstances[instanceId];
        const turnOn = enabled.includes(instanceId) && current?.enabled !== true;
        if (!turnOn && (!binaryPath || current?.config?.binaryPath === binaryPath)) continue;
        await Effect.runPromise((upstream.client["server.updateSettings"]!({
          patch: {},
          providerInstanceMutation: {
            operation: "upsert",
            instanceId,
            instance: {
              ...current,
              driver: instanceId,
              ...(turnOn ? { enabled: true } : {}),
              ...(binaryPath ? { config: { ...current?.config, binaryPath } } : {}),
            },
          },
        }) as Effect.Effect<unknown>).pipe(Effect.timeout("15 seconds")));
      }
    } catch {
      await upstream.close().catch(() => undefined);
      throw new T3CloudError("provider_error", "Could not set up the agents in this thread.");
    }
  }

  private async issueT3Token(account: SandboxAccount, ref: string, root: string) {
    const result = await this.svc.provider.exec(
      account,
      ref,
      `t3 auth session issue --base-dir ${root}/home --ttl 3650d --label t3cloud --token-only 2>/dev/null`,
    );
    const token = result.stdout.trim().split("\n").at(-1)?.trim() ?? "";
    if (result.exitCode !== 0 || !token) throw new Error("could not issue a T3 token in the sandbox");
    return token;
  }

  private async captureManifest(
    account: SandboxAccount,
    ref: string,
    root: string,
    settings: BuildSettings,
    environmentId: string,
    workspace: string,
  ): Promise<BuildManifest> {
    const endpoint = await this.startT3(account, ref, root, workspace);
    const [token, { launchers }] = await Promise.all([this.issueT3Token(account, ref, root), this.installed(account, ref, root)]);
    const upstream = await connectUpstream(endpoint, token);
    try {
      await this.configureProviders(upstream, launchers, settings.providers.enabled);
      const refresh = () => Effect.runPromise(
        (upstream.client["server.refreshProviders"]!({ cwd: workspace, fresh: true }) as Effect.Effect<unknown>).pipe(
          Effect.timeout("90 seconds"),
          Effect.map((answer) => toJson("server.refreshProviders", answer) as { providers: readonly Record<string, unknown>[] }),
          Effect.catch(() => Effect.succeed(null)),
        ),
      );
      let checked = await refresh();
      for (let attempt = 0; attempt < PROVIDER_CHECKS && checked && !allChecked(checked.providers, settings.providers.enabled); attempt++) {
        await Bun.sleep(500);
        checked = await refresh();
      }
      const config =
        checked ??
        (toJson(
          "server.getConfig",
          await Effect.runPromise(upstream.client["server.getConfig"]!({}) as Effect.Effect<unknown>),
        ) as { providers: readonly Record<string, unknown>[] });
      const enabled = new Set(settings.providers.enabled);
      const providers = config.providers.filter((provider) => enabled.has(String(provider.instanceId)));
      const repositories = await Promise.all(environmentFolders(environmentId, settings.repositories).map(async ({ id, folder }) => {
        const git = await this.svc.provider.exec(
          account,
          ref,
          `cd ${workspace}/${folder} && git rev-parse --abbrev-ref HEAD 2>/dev/null; git rev-parse HEAD 2>/dev/null`,
        );
        const [branch, head] = git.stdout.trim().split("\n");
        return { id, folder, branch: branch || null, head: head || null };
      }));
      return { providers, repositories };
    } finally {
      await upstream.close().catch(() => undefined);
      await this.svc.provider.exec(account, ref, stopProcess(`--base-dir ${root}/home`)).catch(() => undefined);
    }
  }

  whenAwakeOrGone(threadId: string, resolve: (awake: boolean) => void) {
    if (this.awake.has(threadId)) {
      resolve(true);
      return () => undefined;
    }
    const set = this.waiters.get(threadId) ?? new Set();
    set.add(resolve);
    this.waiters.set(threadId, set);
    return () => {
      set.delete(resolve);
      if (set.size === 0 && this.waiters.get(threadId) === set) this.waiters.delete(threadId);
    };
  }

  waitingOn(threadId: string) {
    return this.waiters.get(threadId)?.size ?? 0;
  }

  private settle(threadId: string, awake: boolean) {
    const set = this.waiters.get(threadId);
    this.waiters.delete(threadId);
    for (const resolve of set ?? []) resolve(awake);
    if (awake) return;
    this.starting.remove(threadId);
    for (const listener of this.goneListeners) listener(threadId);
  }

  isAwake(threadId: string) {
    return this.awake.has(threadId);
  }

  private serialize<T>(threadId: string, step: () => Promise<T>): Promise<T> {
    return this.transitions.run(threadId, step);
  }

  private async detach(threadId: string) {
    const awake = this.awake.get(threadId);
    this.awake.delete(threadId);
    if (awake) await awake.upstream.close().catch(() => undefined);
  }

  private async connect(account: SandboxAccount, ref: string, endpoint: SandboxEndpoint, token: string, root: string, thread: ThreadOwner) {
    const connected = await this.openT3(account, ref, endpoint, token, root, await this.enabledProviders(thread));
    await this.applySettings(connected.upstream, thread, { ref, mcp: connected.mcp }, account);
    return connected;
  }

  private async enabledProviders({ organizationId, environmentId }: Pick<ThreadOwner, "organizationId" | "environmentId">) {
    const [environment] = await this.svc.db.select({ providers: schema.environment.providers }).from(schema.environment).where(and(
      eq(schema.environment.id, environmentId), eq(schema.environment.organizationId, organizationId),
    ));
    return environment?.providers.enabled ?? [];
  }

  private inspect(account: SandboxAccount, ref: string, root: string) {
    const reaches = this.reachesServer(account, ref);
    const installed = this.installed(account, ref, root);
    installed.catch(() => undefined);
    return { reaches, installed };
  }

  private async openT3(
    account: SandboxAccount, ref: string, endpoint: SandboxEndpoint, token: string, root: string, enabled: readonly string[],
    { reaches, installed } = this.inspect(account, ref, root),
  ) {
    const upstream = await connectUpstream(endpoint, token);
    const { launchers, hasScreens, names } = await installed.catch(async (error) => {
      await upstream.close().catch(() => undefined);
      throw error;
    });
    await this.configureProviders(upstream, launchers, enabled);
    return { upstream, mcp: newMcpBinding(names, await reaches, hasScreens) };
  }

  offersThreadTools() {
    return this.svc.config.sandboxProvider === "local" || !isLoopback(this.svc.config.publicUrl);
  }

  private async reachesServer(account: SandboxAccount, ref: string, checks = 1) {
    if (!this.offersThreadTools()) return false;
    const url = shellQuote(`${this.svc.config.publicUrl}/healthz`);
    for (let check = 1; ; check++) {
      const reached = await this.svc.provider.exec(account, ref, `curl -fsS -m ${REACH_SECONDS} -o /dev/null ${url} && echo yes || true`)
        .then(({ stdout }) => stdout.includes("yes"), () => false);
      if (reached || check >= checks) return reached;
      await Bun.sleep(1000);
    }
  }

  private async reachesRelay({ manifest }: BuildRow, account: SandboxAccount, ref: string) {
    if ((manifest as BuildManifest | null)?.relaysModels) return this.offersThreadTools();
    return this.reachesServer(account, ref);
  }

  private async applySettings(upstream: Upstream, thread: ThreadOwner, sandbox: Pick<Connected, "ref" | "mcp">, account: SandboxAccount) {
    try {
      const [settings, enabled] = await Promise.all([
        this.settings.read({ organizationId: thread.organizationId, userId: thread.ownerUserId }),
        this.enabledProviders(thread),
      ]);
      await this.pushSettings(upstream, sandboxSettings(settings, thread.projectId, enabled));
      await this.syncMcp(upstream, thread, settings, sandbox, account);
    } catch (error) {
      console.error("[t3cloud] could not apply T3 Code settings to a thread", error);
    }
  }

  async updateSettings(owner: Owner, patch: ServerSettingsPatch) {
    const next = await this.settings.update(owner, patch);
    if (changesMcpServers(patch)) await this.mcp.prune(owner, allServers(next));
    this.shells.settingsChanged(owner.organizationId, owner.userId);
    void this.refreshOwned(owner, (awake, account) => this.applySettings(awake.upstream, awake.thread, awake, account));
    return this.settings.forClient(owner);
  }

  private async markAwake(sandboxId: string) {
    await this.svc.db
      .update(schema.sandbox)
      .set({ state: "awake", lastActivityAt: new Date(), lastError: null })
      .where(eq(schema.sandbox.id, sandboxId));
  }

  async startThread(input: {
    organizationId: string;
    userId: string;
    environmentId: string;
    projectId: string;
    threadId: string;
    linkId?: string;
    launch?: Launch;
  }) {
    if (!THREAD_ID.test(input.threadId) && !(input.linkId && IMPORTED_THREAD_ID.test(input.threadId))) throw new T3CloudError("invalid_input", "Thread ids must be letters, digits, - or _.");
    const build = await this.latestBuild(input);
    if (!build)
      throw new T3CloudError("precondition_failed", "This environment has no ready build yet. Wait for its build to finish.");
    await this.limits.checkMonth(input.organizationId);
    const inserted = await this.svc.db
      .insert(schema.thread)
      .values({
        id: input.threadId,
        organizationId: input.organizationId,
        environmentId: input.environmentId,
        projectId: input.projectId,
        ownerUserId: input.userId,
        buildId: build.id,
        linkId: input.linkId ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (!inserted.length) throw new T3CloudError("conflict", "That thread id is taken.");
    if (input.launch && !IMPORTED_THREAD_ID.test(input.threadId)) this.starting.add(inserted[0]!, input.launch);
    return this.serialize(input.threadId, async () => {
      const prepared = (await this.takeWarm(input, build)) ?? (await this.prepareFor(input, build));
      const started = await this.claim(prepared, build, inserted[0]!).catch(async (error) => {
        await this.discard(prepared);
        await this.abandonThread(input.threadId);
        throw startFailed(error);
      });
      if (prepared.codeMoved)
        void this.rebuildIfOld(input).catch((error) => console.error("[t3cloud] could not rebuild an environment whose code moved on", error));
      return started;
    });
  }

  private async latestBuild({ organizationId, environmentId }: EnvironmentOwner) {
    const [build] = await this.svc.db
      .select()
      .from(schema.build)
      .where(
        and(
          eq(schema.build.environmentId, environmentId),
          eq(schema.build.organizationId, organizationId),
          eq(schema.build.status, "ready"),
          isNotNull(schema.build.snapshotRef),
        ),
      )
      .orderBy(desc(schema.build.number))
      .limit(1);
    return build ?? null;
  }

  private async rebuildIfOld({ organizationId, environmentId, userId }: EnvironmentOwner) {
    const [last] = await this.svc.db
      .select({ createdAt: schema.build.createdAt })
      .from(schema.build)
      .where(eq(schema.build.environmentId, environmentId))
      .orderBy(desc(schema.build.number))
      .limit(1);
    if (last && last.createdAt.getTime() < Date.now() - REBUILD_AFTER_MS)
      await this.startBuild(organizationId, environmentId, userId).catch((error) => {
        if (!isLimit(error)) throw error;
      });
  }

  private async prepareFor(input: EnvironmentOwner & { threadId: string }, build: BuildRow) {
    try {
      const slot = await this.limits.admit(input.organizationId, { mayMakeRoom: true });
      return await this.prepare(input, build, input.threadId, slot).finally(slot.release);
    } catch (error) {
      await this.abandonThread(input.threadId);
      if (!(error instanceof SnapshotGone)) throw error;
      await this.startBuildIfPossible(input.organizationId, input.environmentId, input.userId);
      throw new T3CloudError("precondition_failed",
        "This environment's build is no longer in the sandbox account, so t3cloud is building it again. Start the thread when that build is ready.");
    }
  }

  private async prepare(owner: EnvironmentOwner, build: BuildRow, threadId: string | null, slot: Slot): Promise<Prepared> {
    const provider = this.svc.provider;
    const account = await this.accountFor({ ...build, accountFingerprint: null });
    const [id] = slot.sandboxIds;
    const [planned] = await this.svc.db
      .insert(schema.sandbox)
      .values({
        id,
        organizationId: owner.organizationId,
        threadId,
        sandboxProvider: account.provider,
        accountFingerprint: accountFingerprint(account),
        root: "",
        state: "starting",
        lastWakeAt: new Date(),
      })
      .returning();
    const ofSandbox = eq(schema.sandbox.id, planned!.id);
    const ref = await provider.create(account, {
      source: { kind: "snapshot", id: build.snapshotRef! },
      resources: build.settings.resources ?? DEFAULT_RESOURCES,
      metadata: {
        t3cloud: "thread", t3cloudSandbox: planned!.id, t3cloudOrganization: owner.organizationId,
        ...(threadId ? { t3cloudThread: threadId } : {}),
      },
      network: this.networkFor(build.settings),
    }).catch(async (error) => {
      await this.giveUpOn(planned!, error);
      throw isNotFound(error) ? new SnapshotGone() : error;
    });
    const root = provider.root(account, ref);
    const [row] = await this.svc.db.update(schema.sandbox).set({ providerRef: ref, root }).where(ofSandbox).returning()
      .catch(async (error) => {
        await provider.kill(account, ref).catch(() => undefined);
        throw error;
      });
    await this.usage.started({
      sandboxId: row!.id, ...owner, threadId, kind: threadId ? "thread" : "prepared",
      sandboxProvider: account.provider, resources: build.settings.resources ?? DEFAULT_RESOURCES,
    });
    try {
      const fromOrganization = new Set<string>();
      const env = await this.sandboxEnv(owner.organizationId, build.settings, owner.environmentId, [], fromOrganization);
      const binding = await this.github.bind(owner, env);
      const github = binding ? { binding, organizationId: owner.organizationId, userId: owner.userId, ref, expiresAt: 0 } : null;
      const githubPath = github && account.provider === "local" ? launcherProfile(root + "/github", ["gh"]) : "";
      const setUpAgents = async () => {
        const { codex, claude, profile } = await this.providers.install(owner, account, ref, build.settings.providers.enabled);
        const models = await setUpModels(this.svc, account, {
          id: row!.id, organizationId: owner.organizationId, ref, env, fromOrganization, ownClaude: claude.expiresAt !== Infinity,
          reaches: () => this.reachesRelay(build, account, ref),
        });
        await provider.writeFile(account, ref, `${root}/env`, envFile(models.env) + models.profile + profile + githubPath);
        return { codex, claude };
      };
      const setUpGit = () => github
        ? this.updateGitHub(github, account, true)
        : execOk(provider, account, ref, "prepare the sandbox", `git config --global credential.helper ${shellQuote(`${root}/git-credential`)}`);
      const [{ codex, claude }] = await Promise.all([setUpAgents(), setUpGit()]);
      const inspected = this.inspect(account, ref, root);
      const [codeMoved, { endpoint, token, upstream, mcp }] = await Promise.all([
        this.freshenCode(account, ref, root, build.settings),
        (async () => {
          const endpoint = await this.startT3(account, ref, root, root);
          const token = await this.issueT3Token(account, ref, root);
          await this.svc.db
            .update(schema.sandbox)
            .set({ codexAccountId: codex?.id, githubBinding: binding })
            .where(eq(schema.sandbox.id, row!.id));
          return { endpoint, token, ...(await this.openT3(account, ref, endpoint, token, root, await this.enabledProviders(owner), inspected)) };
        })(),
      ]);
      return { row: row!, account, ref, root, endpoint, token, upstream, codex, claude, github, binding, mcp, codeMoved };
    } catch (error) {
      await this.removeOrRetryLater(row!);
      throw startFailed(error);
    }
  }

  private async freshenCode(account: SandboxAccount, ref: string, root: string, settings: BuildSettings) {
    const checkouts = settings.repositories.filter(followsABranch).map((repository) => ({
      path: `${root}/build/workspace/${repository.folder}`, ref: repository.ref,
    }));
    if (!checkouts.length) return false;
    const run = (command: string, timeoutMs?: number) => this.svc.provider.exec(account, ref, `. ${root}/env; ${command}`, { timeoutMs });
    try {
      await run(fetchCommand(checkouts), FETCH_MS);
      return movedForward((await run(fastForwardCommand(checkouts))).stdout);
    } catch (error) {
      console.error("[t3cloud] could not bring a thread's code up to date, so it starts from its build", error);
      return false;
    }
  }

  private async claim({ row, account, ref, root, upstream, endpoint, token, codex, claude, github, mcp }: Prepared, build: BuildRow, thread: ThreadOwner) {
    const workspace = threadWorkspace(root, thread.id);
    await Promise.all([
      execOk(this.svc.provider, account, ref, "prepare the thread workspace",
        `mkdir -p ${threadRoot(root, thread.id)} && mv ${root}/build/workspace ${workspace}`),
      this.applySettings(upstream, thread, { ref, mcp }, account),
    ]);
    const folders = environmentFolders(thread.environmentId, build.settings.repositories);
    for (const { id, folder } of folders) {
      await Effect.runPromise(
        upstream.client["projects.mutate"]!({
          type: "project.create",
          commandId: crypto.randomUUID(),
          projectId: id,
          title: folder,
          workspaceRoot: `${workspace}/${folder}`,
        }) as Effect.Effect<unknown>,
      );
    }
    const cipher = await this.svc.keys.cipher(thread.organizationId);
    await this.svc.db.update(schema.sandbox)
      .set({ threadId: thread.id, t3Token: cipher.seal(token, purpose.sandboxToken(row.id)) })
      .where(eq(schema.sandbox.id, row.id));
    await this.usage.claimed(row.id, thread.id);
    this.attach({ threadId: thread.id, sandboxId: row.id, placement: row, ref, thread, upstream, endpoint, token, codex, claude, github, mcp });
    await this.markAwake(row.id);
    void this.svc.provider.keepAlive(account, ref).catch(() => undefined);
    const folder = folders.find((candidate) => candidate.id === thread.projectId)?.folder ?? folders[0]!.folder;
    return { client: upstream.client, worktreePath: `${workspace}/${folder}` };
  }

  private async warmInputs(owner: EnvironmentOwner, build: BuildRow) {
    const [account, env, accounts, enabled] = await Promise.all([
      this.accountFor({ ...build, accountFingerprint: null }),
      this.sandboxEnv(owner.organizationId, build.settings, owner.environmentId),
      this.providers.accountIds(owner),
      this.enabledProviders(owner),
    ]);
    const binding = await this.github.bind(owner, env);
    return createHash("sha256").update(JSON.stringify([build.id, accountFingerprint(account), env, accounts, enabled, binding])).digest("hex");
  }

  async prewarm(owner: EnvironmentOwner) {
    if (!this.svc.config.prewarm) return;
    const build = await this.latestBuild(owner);
    if (!build) return;
    const inputs = await this.warmInputs(owner, build);
    const key = warmKey(owner);
    const current = this.warm.get(key);
    if (this.stopping || (current?.environmentId === owner.environmentId && current.inputs === inputs)) return;
    this.discardWarm(key);
    const ready = this.prepareAhead(owner, build, () => warm).catch((error) => {
      if (!isLimit(error)) console.error("[t3cloud] could not prepare a sandbox ahead of its thread", error);
      if (this.warm.get(key) === warm) this.discardWarm(key);
      return null;
    });
    const warm: Warm = {
      organizationId: owner.organizationId, environmentId: owner.environmentId, inputs, ready, admitted: false, dropped: false,
      expiry: setTimeout(() => {
        if (this.warm.get(key) === warm) this.discardWarm(key);
      }, WARM_MS),
    };
    this.warm.set(key, warm);
  }

  private async prepareAhead(owner: EnvironmentOwner, build: BuildRow, warm: () => Warm) {
    const slot = await this.limits.admit(owner.organizationId, { mayMakeRoom: false });
    try {
      if (warm().dropped) return null;
      warm().admitted = true;
      return await this.prepare(owner, build, null, slot);
    } finally {
      slot.release();
    }
  }

  private async takeWarm(owner: EnvironmentOwner, build: BuildRow) {
    const key = warmKey(owner);
    const warm = this.warm.get(key);
    if (warm?.environmentId !== owner.environmentId) return null;
    clearTimeout(warm.expiry);
    this.warm.delete(key);
    const current = await this.warmInputs(owner, build).catch(() => null);
    if (current !== warm.inputs) {
      this.discardLater(warm);
      return null;
    }
    const prepared = await warm.ready;
    if (!prepared) return null;
    const answers = await Effect.runPromise(
      (prepared.upstream.client["server.probe"]!({}) as Effect.Effect<unknown, unknown>).pipe(Effect.timeout(WARM_PROBE)),
    ).then(() => true, () => false);
    if (answers) return prepared;
    this.discardLater(warm);
    return null;
  }

  private discardWarm(key: string) {
    const warm = this.warm.get(key);
    if (!warm) return;
    clearTimeout(warm.expiry);
    this.warm.delete(key);
    return this.discardLater(warm);
  }

  private discardLater(warm: Warm) {
    warm.dropped = true;
    const work: Promise<void> = warm.ready.then((prepared) => (prepared ? this.discard(prepared) : undefined)).finally(() => this.discarding.delete(work));
    this.discarding.set(work, warm);
    return work;
  }

  private async discard({ row, upstream }: Prepared) {
    await upstream.close().catch(() => undefined);
    await this.removeOrRetryLater(row);
  }

  private async abandonThread(threadId: string) {
    const [thread] = await this.svc.db.delete(schema.thread).where(eq(schema.thread.id, threadId)).returning({ organizationId: schema.thread.organizationId });
    this.settle(threadId, false);
    if (thread) this.shells.publish(thread.organizationId, { kind: "thread.removed", location: "active", threadId });
  }

  async launchThread(started: { client: T3Client; worktreePath: string }, threadId: string, payload: Record<string, unknown>) {
    const strategy = payload.workspaceStrategy as { type?: string; branch?: string } | undefined;
    const request = {
      ...payload,
      threadId,
      workspaceStrategy: {
        type: "existing_worktree",
        worktreePath: started.worktreePath,
        ...(strategy?.branch ? { branch: strategy.branch } : {}),
      },
    };
    try {
      const launched = await Effect.runPromise(started.client["orchestration.launchThread"]!(request) as Effect.Effect<unknown, unknown>);
      this.starting.reachedSandbox(threadId);
      return launched;
    } catch (error) {
      await this.deleteThread(threadId).catch(() => undefined);
      throw error;
    }
  }

  liveProviders(owner: Owner) {
    return this.ownedBy(owner)
      .filter((a) => a.providers.length)
      .sort((a, b) => b.lastActivity - a.lastActivity)
      .map((a) => ({
        environmentId: a.thread.environmentId, createdAt: a.thread.createdAt.getTime(),
        codexId: a.codex?.id ?? null, providers: a.providers,
      }));
  }

  recordProviders(threadId: string, providers: ProviderStatus[]) {
    const awake = this.awake.get(threadId);
    if (!awake || !providers.length) return;
    const combined = new Map(awake.providers.map((p) => [p.instanceId, p]));
    for (const provider of providers) combined.set(provider.instanceId, provider);
    awake.providers = [...combined.values()];
    this.shells.configChanged(awake.thread.organizationId, awake.thread.ownerUserId);
  }

  private attach(connected: Connected) {
    const { threadId, upstream } = connected;
    const awake: Awake = {
      ...connected,
      providers: [],
      lastActivity: Date.now(),
      lastKeepAlive: Date.now(),
      activeRun: false,
      backgroundWork: false,
      waitsForPerson: false,
      shell: connected.thread.shell,
      stored: null,
      listed: Promise.withResolvers(),
      innerThreads: new Set(),
      unsaved: true,
      saving: null,
      lastSave: Date.now(),
    };
    if (awake.shell) awake.listed.resolve();
    void awake.listed.promise.then(() => this.starting.remove(threadId));
    this.awake.set(threadId, awake);
    this.settle(threadId, true);
    const refresh = upstream.client["server.refreshProviders"]!({ fresh: true }) as Effect.Effect<unknown>;
    void Effect.runPromise(refresh.pipe(Effect.timeout("45 seconds"))).then((answer) => {
      if (this.awake.get(threadId) !== awake) return;
      const { providers } = toJson("server.refreshProviders", answer) as { providers: ProviderStatus[] };
      this.recordProviders(threadId, providers);
    }).catch(() => undefined);
    const shell = upstream.client["orchestration.subscribeShell"]!({}) as Stream.Stream<Record<string, unknown>>;
    Effect.runFork(
      Stream.runForEach(shell, (item) =>
        Effect.promise(async () => {
          const update = toJson("orchestration.subscribeShell", item) as Record<string, unknown>;
          await this.recordInnerThreads(awake, update).catch((error) => console.error("[t3cloud] could not record a thread's subagents", error));
          await this.applyShell(awake, update).catch((error) => console.error("[t3cloud] shell update failed", error));
        }),
      ).pipe(
        Effect.catchCause(() => Effect.void),
      ) as Effect.Effect<void>,
    );
  }

  private async recordInnerThreads(awake: Awake, item: Record<string, unknown>) {
    if (this.awake.get(awake.threadId) !== awake) return;
    const threads = item.kind === "snapshot" ? (item.snapshot as { threads: { id: string }[] }).threads
      : item.kind === "thread.updated" ? [item.thread as { id: string }] : [];
    const found = threads.map(({ id }) => id).filter((id) => id !== awake.threadId && !awake.innerThreads.has(id));
    if (!found.length) return;
    await this.svc.db.insert(schema.innerThread).values(found.map((id) => ({ id, sandboxThreadId: awake.threadId }))).onConflictDoNothing();
    for (const id of found) awake.innerThreads.add(id);
  }

  private async applyShell(awake: Awake, item: Record<string, unknown>) {
    if (this.awake.get(awake.threadId) !== awake) return;
    const own = (thread: Record<string, unknown> | undefined) => thread && thread.id === awake.threadId;
    let thread: Record<string, unknown> | undefined;
    if (item.kind === "snapshot") {
      const snapshot = item.snapshot as { threads: Record<string, unknown>[] };
      const listed = snapshot.threads.find((candidate) => own(candidate));
      thread = listed && this.withVisitWhileAsleep(awake, listed);
    } else if (item.kind === "thread.updated" && own(item.thread as Record<string, unknown>)) {
      thread = item.thread as Record<string, unknown>;
    } else if (item.kind === "thread.patched" && item.threadId === awake.threadId) {
      if (!awake.shell) return;
      thread = { ...awake.shell, ...(item.patch as Record<string, unknown>) };
    } else return;
    if (!thread) return;
    awake.lastActivity = Date.now();
    const finished = awake.activeRun && !thread.activeRunId;
    awake.activeRun = Boolean(thread.activeRunId);
    awake.unsaved = true;
    awake.backgroundWork = waitsForBackgroundWork(thread);
    const keepsProcesses = keepsProcessesAsleep(awake.placement.sandboxProvider);
    awake.waitsForPerson = keepsProcesses && waitsForPerson(thread);
    if (String(thread.projectId) !== awake.thread.projectId) return;
    const title = typeof thread.title === "string" ? thread.title : "New thread";
    const archived = thread.archivedAt !== null && thread.archivedAt !== undefined;
    const shell = storableShell(thread, keepsProcesses);
    const stored = JSON.stringify([shell, title, archived]);
    if (stored !== awake.stored) {
      const cipher = await this.svc.keys.cipher(awake.thread.organizationId);
      await this.svc.db
        .update(schema.thread)
        .set({ shell, title: cipher.seal(title, purpose.threadTitle(awake.threadId)), archived, lastActiveAt: new Date() })
        .where(eq(schema.thread.id, awake.threadId));
      awake.shell = shell;
      awake.stored = stored;
      awake.listed.resolve();
    }
    if (finished) void this.saveConversation(awake);
    if (archived)
      this.shells.publish(awake.thread.organizationId, {
        kind: "thread.removed",
        location: "active",
        threadId: awake.threadId,
      });
    else
      this.shells.publish(awake.thread.organizationId, {
        kind: "thread.updated",
        location: "active",
        thread,
      });
    for (const hear of this.shellListeners)
      hear({ organizationId: awake.thread.organizationId, userId: awake.thread.ownerUserId, threadId: awake.threadId, shell: thread });
  }

  private async saveConversation(awake: Awake) {
    while (awake.saving) await awake.saving;
    if (!awake.unsaved) return;
    awake.unsaved = false;
    awake.lastSave = Date.now();
    awake.saving = this.conversations.save(awake).then((saved) => {
      awake.saving = null;
      if (!saved) awake.unsaved = true;
    });
    await awake.saving;
  }

  private withVisitWhileAsleep({ threadId, thread, upstream }: Awake, shell: Record<string, unknown>) {
    const visitedAt = thread.shell?.lastVisitedAt;
    if (typeof visitedAt !== "string" || !isLater(visitedAt, shell.lastVisitedAt)) return shell;
    const visit = { type: "thread.visit", commandId: crypto.randomUUID(), threadId, visitedAt };
    void Effect.runPromise(upstream.client["orchestration.dispatchCommand"]!(visit) as Effect.Effect<unknown, unknown>).catch((error) =>
      console.error("[t3cloud] could not record that a thread was read while it slept", error),
    );
    return { ...shell, lastVisitedAt: visitedAt };
  }

  async visitAsleep(threadId: string, visitedAt: string) {
    const [row] = await this.svc.db.select().from(schema.thread).where(eq(schema.thread.id, threadId));
    const seen = row?.shell?.lastVisitedAt;
    if (!row?.shell || !isLater(visitedAt, seen)) return;
    const shell = { ...row.shell, lastVisitedAt: visitedAt };
    await this.svc.db.update(schema.thread).set({ shell }).where(eq(schema.thread.id, threadId));
    const cipher = await this.svc.keys.cipher(row.organizationId);
    const title = row.title ? cipher.open(row.title, purpose.threadTitle(threadId)) : "New thread";
    if (!row.archived)
      this.shells.publish(row.organizationId, { kind: "thread.updated", location: "active", thread: { ...shell, id: threadId, title } });
  }

  async isGone(threadId: string) {
    const [row] = await this.svc.db.select({ state: schema.sandbox.state }).from(schema.sandbox).where(eq(schema.sandbox.threadId, threadId));
    return !row || row.state === "gone" || row.state === "deleting";
  }

  async whenListed(threadId: string) {
    await Promise.race([this.awake.get(threadId)?.listed.promise, Bun.sleep(LISTED_WITHIN_MS)]);
  }

  touch(threadId: string) {
    const awake = this.awake.get(threadId);
    if (awake) awake.lastActivity = Date.now();
  }

  private async awakeFor(threadId: string): Promise<Awake> {
    const awake = this.awake.get(threadId);
    if (awake) {
      awake.lastActivity = Date.now();
      return awake;
    }
    await this.wake(threadId);
    const woke = this.awake.get(threadId);
    if (!woke) throw new T3CloudError("provider_error", "The thread's sandbox did not wake.");
    return woke;
  }

  async clientFor(threadId: string): Promise<T3Client> {
    return (await this.awakeFor(threadId)).upstream.client;
  }

  async endpointFor(threadId: string) {
    const { endpoint, token } = await this.awakeFor(threadId);
    return { endpoint, token };
  }

  async workshop(threadId: string) {
    const { ref, placement } = await this.awakeFor(threadId);
    const account = await this.accountFor(placement);
    const provider = this.svc.provider;
    return {
      root: provider.root(account, ref),
      write: (path: string, content: string | Uint8Array<ArrayBuffer>) => provider.writeFile(account, ref, path, content),
      run: (command: string, timeoutMs?: number) => provider.exec(account, ref, command, { timeoutMs }),
    };
  }

  private reconnect(threadId: string) {
    return this.serialize(threadId, () => this.detach(threadId)).then(() => this.wake(threadId));
  }

  wake(threadId: string) {
    return this.connectTo(threadId, true);
  }

  private rejoin(threadId: string) {
    return this.connectTo(threadId, false);
  }

  private connectTo(threadId: string, start: boolean) {
    return this.serialize(threadId, async () => {
      if (this.awake.has(threadId)) return;
      const [row] = await this.svc.db.select().from(schema.sandbox).where(eq(schema.sandbox.threadId, threadId));
      if (!row?.providerRef || !row.t3Token) throw new T3CloudError("not_found", "The thread has no sandbox.");
      if (row.state === "gone" || row.state === "deleting")
        throw new T3CloudError("precondition_failed", GONE);
      const account = await this.accountFor(row);
      const provider = this.svc.provider;
      let running = false;
      let slot: Slot | null = null;
      try {
        const state = await provider.state(account, row.providerRef);
        if (state !== "running") await this.usage.foundStopped(row.id);
        if (state === "gone") {
          if (this.madeWithAnotherKey(row, account)) throw new T3CloudError("precondition_failed", inAnotherAccount(row.sandboxProvider));
          await this.svc.db
            .update(schema.sandbox)
            .set({ state: "gone", lastError: "The sandbox no longer exists at the provider." })
            .where(eq(schema.sandbox.id, row.id));
          throw new T3CloudError("precondition_failed", GONE);
        }
        await this.rememberAccount(row, account);
        if (state === "paused" && !start) {
          await this.svc.db.update(schema.sandbox).set({ state: "asleep" }).where(eq(schema.sandbox.id, row.id));
          return;
        }
        if (state === "paused") slot = await this.limits.admit(row.organizationId, { mayMakeRoom: true, sandboxId: row.id });
        if (start)
          await this.svc.db
            .update(schema.sandbox)
            .set({ state: "starting", lastWakeAt: new Date() })
            .where(eq(schema.sandbox.id, row.id));
        running = true;
        if (state === "paused") await provider.resume(account, row.providerRef);
        const ref = row.providerRef;
        const [thread] = await this.svc.db.select().from(schema.thread).where(and(
          eq(schema.thread.id, threadId), eq(schema.thread.organizationId, row.organizationId),
        ));
        if (!thread) throw new T3CloudError("not_found", "No such thread.");
        await this.usage.runningThread(row, thread);
        const owner = { organizationId: row.organizationId, userId: thread.ownerUserId };
        const github = row.githubBinding ? { ...owner, binding: row.githubBinding, ref, expiresAt: 0 } : null;
        const codex = row.codexAccountId ? { owner, ref, id: row.codexAccountId, expiresAt: 0 } : null;
        const claude = { owner, ref, expiresAt: 0 };
        const credentials = await Promise.allSettled([
          github && this.updateGitHub(github, account),
          codex && this.providers.update(codex, account),
          this.providers.updateClaude(claude, account),
        ]);
        for (const result of credentials)
          if (result.status === "rejected") console.error("[t3cloud] could not refresh a thread's sign-ins on wake", result.reason);
        const endpoint = await provider.endpoint(account, ref, T3_PORT);
        const alive = await askT3(endpoint).then(
          (response) => response.ok,
          () => false,
        );
        if (!alive) await this.startT3(account, ref, row.root, threadWorkspace(row.root, threadId));
        const cipher = await this.svc.keys.cipher(row.organizationId);
        const token = cipher.open(row.t3Token, purpose.sandboxToken(row.id));
        const { upstream, mcp } = await this.connect(account, ref, endpoint, token, row.root, thread);
        this.attach({ threadId, sandboxId: row.id, placement: row, ref, thread, upstream, endpoint, token, codex, claude, github, mcp });
        await this.markAwake(row.id);
      } catch (error) {
        if (!start) throw error;
        const stopped = !running || (await provider.pause(account, row.providerRef).then(() => true, isNotFound));
        if (running && stopped) await this.usage.stopped(row.id);
        const message = errorText(error);
        await this.svc.db
          .update(schema.sandbox)
          .set({ state: stopped ? "asleep" : "awake", lastActivityAt: new Date(), lastError: message.slice(0, 2000) })
          .where(and(eq(schema.sandbox.id, row.id), ne(schema.sandbox.state, "gone")));
        throw error instanceof T3CloudError ? error : new T3CloudError("provider_error", `Waking the sandbox failed: ${message}`);
      } finally {
        slot?.release();
      }
    });
  }

  private madeWithAnotherKey(row: { accountFingerprint: string | null }, account: SandboxAccount) {
    return row.accountFingerprint !== null && row.accountFingerprint !== accountFingerprint(account);
  }

  private async rememberAccount(row: { id: string; accountFingerprint: string | null }, account: SandboxAccount) {
    const current = accountFingerprint(account);
    if (row.accountFingerprint !== current)
      await this.svc.db.update(schema.sandbox).set({ accountFingerprint: current }).where(eq(schema.sandbox.id, row.id));
  }

  sleep(threadId: string, when: "always" | "left" | "idle" = "always") {
    const lastActivity = this.awake.get(threadId)?.lastActivity;
    return this.serialize(threadId, async () => {
      const awake = this.awake.get(threadId);
      if (when === "left" && awake) return;
      if (awake) await this.saveConversation(awake);
      if (when === "idle" && awake && (awake.lastActivity !== lastActivity || isWorking(awake))) return;
      await this.detach(threadId);
      const [row] = await this.svc.db.select().from(schema.sandbox).where(eq(schema.sandbox.threadId, threadId));
      if (!row?.providerRef || row.state === "gone" || row.state === "deleting") return;
      await this.svc.provider.pause(await this.accountFor(row), row.providerRef).catch(ignoreMissing);
      await this.usage.stopped(row.id);
      await this.svc.db.update(schema.sandbox).set({ state: "asleep" }).where(eq(schema.sandbox.id, row.id));
    });
  }

  deleteThread(threadId: string) {
    return this.serialize(threadId, async () => {
      await this.detach(threadId);
      const [thread] = await this.svc.db.select().from(schema.thread).where(eq(schema.thread.id, threadId));
      const sandboxes = await this.svc.db.select().from(schema.sandbox).where(eq(schema.sandbox.threadId, threadId));
      for (const row of sandboxes) await this.removeOrRetryLater(row);
      this.settle(threadId, false);
      if (thread) {
        await this.svc.db.delete(schema.thread).where(eq(schema.thread.id, threadId));
        this.shells.publish(thread.organizationId, { kind: "thread.removed", location: "active", threadId });
      }
    });
  }

  async deleteEnvironmentResources(environmentId: string) {
    for (const [key, warm] of [...this.warm]) if (warm.environmentId === environmentId) this.discardWarm(key);
    await Promise.allSettled([...this.discarding.keys()]);
    const threads = await this.svc.db
      .select({ id: schema.thread.id })
      .from(schema.thread)
      .where(eq(schema.thread.environmentId, environmentId));
    await Promise.all(threads.map((thread) => this.deleteThread(thread.id)));
    const byEnvironment = eq(schema.build.environmentId, environmentId);
    const listed = await this.svc.db.select({ id: schema.build.id }).from(schema.build).where(byEnvironment);
    await Promise.all(listed.map(async ({ id }) => {
      await this.stopBuild(id);
      await this.waitForBuild(id);
    }));
    const builds = await this.svc.db.select().from(schema.build).where(byEnvironment);
    await Promise.all(builds.map((build) => this.deleteSnapshot(build)));
  }

  private async sweep() {
    await this.providers.expire();
    await this.usage.beat(new Set([...this.awake.values()].map(({ sandboxId }) => sandboxId)));
    const now = Date.now();
    const idle = [...this.awake.values()].filter((awake) => !this.transitions.busy(awake.threadId));
    if (!idle.length) return;
    const rows = await this.svc.db
      .select({ sandbox: schema.sandbox, idleMs: schema.environment.idleMs })
      .from(schema.sandbox)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.sandbox.threadId))
      .innerJoin(schema.environment, eq(schema.environment.id, schema.thread.environmentId))
      .where(inArray(schema.sandbox.id, idle.map((awake) => awake.sandboxId)));
    const known = new Map(rows.map((row) => [row.sandbox.id, row]));
    const accounts = new Map<string, Promise<SandboxAccount | null>>();
    const accountOf = (placement: Placement) => {
      const key = [placement.organizationId, placement.sandboxProvider, placement.accountFingerprint].join();
      if (!accounts.has(key)) accounts.set(key, this.accountFor(placement).catch(() => null));
      return accounts.get(key)!;
    };
    await inParallel(idle, async (awake) => {
      const found = known.get(awake.sandboxId);
      if (!found) return;
      const { sandbox: row, idleMs } = found;
      if (isWorking(awake)) awake.lastActivity = now;
      if (now - awake.lastActivity > idleMs) {
        if (this.transitions.busy(awake.threadId)) return;
        await this.sleep(awake.threadId, "idle").catch((error) => console.error("[t3cloud] sleep failed", error));
        return;
      }
      if (awake.activeRun && now - awake.lastSave > SAVE_WHILE_WORKING_MS) void this.saveConversation(awake);
      if (now - awake.lastKeepAlive > KEEP_ALIVE_MS) {
        awake.lastKeepAlive = now;
        const account = await accountOf(row);
        if (account) {
          const state = await this.svc.provider.state(account, awake.ref).catch(() => null);
          if (state === "gone" && this.madeWithAnotherKey(row, account)) return;
          if (state === "running") await this.usage.seen(awake.sandboxId);
          if (state !== null && state !== "running") {
            await this.usage.foundStopped(awake.sandboxId);
            await this.sleep(awake.threadId).catch((error) => console.error("[t3cloud] could not record that a sandbox stopped", error));
            return;
          }
          if (state) await this.rememberAccount(row, account);
          await this.svc.provider.keepAlive(account, awake.ref).catch(() => undefined);
          if (!awake.activeRun && awake.endpoint.expiresAt !== undefined && awake.endpoint.expiresAt < now + ENDPOINT_RENEW_MS) {
            void this.reconnect(awake.threadId).catch((error) => console.error("[t3cloud] could not renew a sandbox's address", error));
            return;
          }
          void this.serialize(awake.threadId, async () => {
            if (this.awake.get(awake.threadId) !== awake) return;
            if (awake.github) await this.updateGitHub(awake.github, account);
            if (awake.codex) await this.providers.update(awake.codex, account);
            await this.providers.updateClaude(awake.claude, account);
            if (awake.mcp.renewAt <= now)
              await this.syncMcp(awake.upstream, awake.thread, await this.settings.read({ organizationId: awake.thread.organizationId, userId: awake.thread.ownerUserId }), awake, account);
          }).catch((error) => console.error("[t3cloud] could not renew a thread's sign-ins", error));
        }
        await this.svc.db
          .update(schema.sandbox)
          .set({ lastActivityAt: new Date(awake.lastActivity) })
          .where(eq(schema.sandbox.id, awake.sandboxId));
      }
    });
  }
}
