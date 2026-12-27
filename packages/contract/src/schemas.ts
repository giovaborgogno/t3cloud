import * as Schema from "effect/Schema";
import { SANDBOX_PROVIDER_IDS } from "./sandbox-providers.ts";
import { SandboxLimits } from "./sizes.ts";

const pattern = (regex: RegExp, message: string) =>
  Schema.String.check(Schema.isPattern(regex, { message }));

export const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));

export const Name = Schema.String.check(
  Schema.isTrimmed({ message: "must not start or end with spaces" }),
  Schema.isMinLength(1, { message: "is required" }),
  Schema.isMaxLength(64, { message: "is at most 64 characters" }),
);

export const VariableName = pattern(
  /^[A-Za-z_][A-Za-z0-9_]{0,127}$/,
  "must be a variable name: letters, digits and _, not starting with a digit",
);

export const Host = pattern(
  /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/,
  "must be a host name such as api.example.com or *.example.com",
);

export const RepositoryUrl = pattern(
  /^(https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._~\/-]+?(\.git)?|[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/,
  "must be an https git URL or owner/name for GitHub",
);

export function normalizeRepositoryUrl(url: string) {
  return url.startsWith("https://") ? url : `https://github.com/${url}.git`;
}

export function folderFromUrl(url: string) {
  const name = url.replace(/\/+$/, "").replace(/\.git$/, "").split("/").at(-1) ?? "";
  return name.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[._-]+/, "").slice(0, 64) || "repo";
}

export function isLoopback(url: string) {
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
}

export function hostedPairingUrl(host: string, token: string) {
  return `https://app.t3.codes/pair?host=${encodeURIComponent(host)}&label=t3cloud#token=${encodeURIComponent(token)}`;
}

export function githubName(url: string) {
  return /^(?:https:\/\/github\.com\/)?([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url)?.[1]!.toLowerCase();
}

export const Folder = pattern(
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
  "must be a folder name: letters, digits, . _ and -",
);

export const Timestamp = Schema.String;

export const ProviderKinds = ["claudeAgent", "codex", "opencode"] as const;
export const ProviderKind = Schema.Literals(ProviderKinds);

export const Network = Schema.Struct({
  mode: Schema.Literals(["full", "limited"]),
  hosts: Schema.Array(Host).check(Schema.isMaxLength(200)),
  packageManagers: Schema.Boolean,
});

export const RepositoryInput = Schema.Struct({
  url: RepositoryUrl,
  ref: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.check(
        Schema.isPattern(/^[A-Za-z0-9._\/][A-Za-z0-9._\/-]{0,199}$/, {
          message: "must be a branch, tag or commit",
        }),
      ),
    ),
  ),
  folder: Schema.optionalKey(Folder),
});

export const Repository = Schema.Struct({
  id: Id,
  url: Schema.String,
  ref: Schema.NullOr(Schema.String),
  folder: Schema.String,
});

export const VariableInput = Schema.Struct({
  name: VariableName,
  value: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32_768))),
  secret: Schema.Boolean,
});

export const Variable = Schema.Struct({
  name: Schema.String,
  value: Schema.NullOr(Schema.String),
  secret: Schema.Boolean,
});

export const BuildStatus = Schema.Literals(["queued", "running", "ready", "failed", "canceled"]);

export const BuildSummary = Schema.Struct({
  id: Id,
  number: Schema.Int,
  status: BuildStatus,
  error: Schema.NullOr(Schema.String),
  createdAt: Timestamp,
  finishedAt: Schema.NullOr(Timestamp),
});

export const Build = Schema.Struct({
  ...BuildSummary.fields,
  environmentId: Id,
  startedAt: Schema.NullOr(Timestamp),
  t3Version: Schema.NullOr(Schema.String),
  providers: Schema.Array(Schema.String),
});

export const SetupScript = Schema.String.check(
  Schema.isMaxLength(65_536, { message: "is at most 64 KB" }),
);

export const SandboxProvider = Schema.Literals(SANDBOX_PROVIDER_IDS);

export const SandboxProviderChoice = Schema.NullOr(SandboxProvider).annotate({
  description: "The sandbox provider this environment's builds and new threads run on, or null to follow the organization's default.",
});

export const SANDBOX_SYSTEMS = ["linux", "t3os"] as const;
export type SandboxSystem = (typeof SANDBOX_SYSTEMS)[number];

export const System = Schema.Literals(SANDBOX_SYSTEMS).annotate({
  description:
    "What each sandbox of the environment runs. linux gives agents a shell. t3os is the provider's t3os template, where every agent session also gets its own screen with a mouse, a keyboard and Chrome, and tools to use them.",
});

export const EnvironmentSummary = Schema.Struct({
  id: Id,
  isDefault: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  repositories: Schema.Array(Repository),
  sandboxProvider: SandboxProviderChoice,
  build: Schema.NullOr(BuildSummary),
  threads: Schema.Int,
  awake: Schema.Int,
  createdAt: Timestamp,
});

export const Resources = Schema.Struct({
  cpus: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 })),
  memoryGb: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 128 })),
  diskGb: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 256 })),
}).annotate({
  description:
    "What each sandbox of the environment gets: vCPUs, memory and free disk. The sizes offered depend on what the environment's sandbox provider allows (account.sandboxProviders lists the limits of each); a larger size is refused.",
});

export const Environment = Schema.Struct({
  ...EnvironmentSummary.fields,
  setupScript: Schema.String,
  network: Network,
  providers: Schema.Array(ProviderKind),
  variables: Schema.Array(Variable),
  idleMinutes: Schema.Int,
  system: System,
  resources: Resources,
  readyBuild: Schema.NullOr(BuildSummary),
});

export const SandboxState = Schema.Literals(["starting", "awake", "asleep", "deleting", "gone", "failed"]);

export const Thread = Schema.Struct({
  id: Id,
  title: Schema.NullOr(Schema.String),
  environmentId: Id,
  environmentName: Schema.String,
  projectId: Id,
  buildNumber: Schema.NullOr(Schema.Int),
  archived: Schema.Boolean,
  sandbox: Schema.NullOr(
    Schema.Struct({
      state: SandboxState,
      lastError: Schema.NullOr(Schema.String),
      lastActivityAt: Timestamp,
      lastWakeAt: Schema.NullOr(Timestamp),
    }),
  ),
  createdAt: Timestamp,
  lastActiveAt: Timestamp,
});

export const Credential = Schema.Struct({
  name: Schema.String,
  updatedAt: Timestamp,
});

export const Connection = Schema.Struct({
  id: Id,
  kind: Schema.Literals(["app", "machine"]),
  clientLabel: Schema.NullOr(Schema.String),
  clientDeviceType: Schema.NullOr(Schema.String),
  createdAt: Timestamp,
  lastSeenAt: Schema.NullOr(Timestamp),
  expiresAt: Timestamp,
});

export const ApiKey = Schema.Struct({
  id: Id,
  name: Schema.NullOr(Schema.String),
  start: Schema.NullOr(Schema.String),
  createdAt: Timestamp,
});

const SandboxSizeOut = Schema.Struct({ cpus: Schema.Int, memoryGb: Schema.Int, diskGb: Schema.Int });

export const SandboxProviderOut = Schema.Struct({
  id: SandboxProvider,
  name: Schema.String,
  website: Schema.String,
  keyUrl: Schema.NullOr(Schema.String),
  credentials: Schema.Array(Schema.Struct({ name: Schema.String, label: Schema.String })),
  configured: Schema.Boolean.annotate({ description: "Whether this organization can run sandboxes here without giving a key." }),
  active: Schema.Boolean.annotate({ description: "Whether this is the default, where environments that don't choose a provider run." }),
  tested: Schema.Boolean.annotate({ description: "False when nobody has run t3cloud on this provider's real service yet." }),
  limits: Schema.NullOr(SandboxLimits),
  largest: SandboxSizeOut.annotate({ description: "The largest sandbox the provider offers on any plan." }),
  sizes: Schema.NullOr(Schema.Array(SandboxSizeOut)).annotate({ description: "The only sizes it offers, or null when vCPUs, memory and disk are chosen separately." }),
  systems: Schema.Array(System).annotate({ description: "The systems an environment can run there." }),
  network: Schema.Literals(["wildcards", "names", "open"]).annotate({
    description: "Whether an environment can limit the internet: with host names and wildcards, with exact host names, or not at all.",
  }),
  preview: Schema.Literals(["private", "public"]).annotate({
    description: "Whether the provider protects the sandbox's URL. A public one is protected only by T3 Code's own sign-in.",
  }),
  sleep: Schema.Literals(["memory", "disk"]).annotate({ description: "What a sleeping sandbox keeps: its running processes, or only its files." }),
  notes: Schema.Array(Schema.String),
});

export const Account = Schema.Struct({
  user: Schema.Struct({ id: Id, email: Schema.String, name: Schema.String }),
  organization: Schema.Struct({ id: Id, name: Schema.String }),
  sandboxAccount: Schema.Struct({
    provider: SandboxProvider,
    configured: Schema.Boolean,
    fromDeployment: Schema.Boolean,
    limits: Schema.NullOr(SandboxLimits),
  }),
});

export const Month = pattern(/^20\d{2}-(0[1-9]|1[0-2])$/, "must use YYYY-MM format, for example 2026-12");

const EstimatedUsd = Schema.NullOr(Schema.Finite).annotate({
  description: "Estimated cost in USD. Returns null if sandboxes ran but no hours had a rate.",
});

const UsageFigures = {
  hours: Schema.Finite,
  unpricedHours: Schema.Finite.annotate({ description: "Hours excluded from the estimate because no rate was available." }),
  estimatedUsd: EstimatedUsd,
};

export const Usage = Schema.Struct({
  month: Month,
  ...UsageFigures,
  running: Schema.Int.annotate({ description: "Current count of starting and running sandboxes, including builds and sandboxes prepared in advance." }),
  environments: Schema.Array(Schema.Struct({ id: Id, name: Schema.NullOr(Schema.String), ...UsageFigures })),
  threads: Schema.Array(Schema.Struct({ id: Id, title: Schema.NullOr(Schema.String), ...UsageFigures })),
  providers: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, ...UsageFigures })),
});

const UsdPerHour = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }));

export const ProviderRate = Schema.Struct({
  provider: SandboxProvider,
  vcpuHour: UsdPerHour,
  memoryGbHour: UsdPerHour,
  diskGbHour: UsdPerHour,
}).annotate({ description: "Custom hourly rates in USD per vCPU, per GB of memory and per GB of disk." });

export const MaxRunning = Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })));
export const MonthlyBudget = Schema.NullOr(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })));
export const MonthlyHours = Schema.NullOr(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 })));
export const ProviderRates = Schema.Array(ProviderRate).check(Schema.isMaxLength(SANDBOX_PROVIDER_IDS.length));

export const UsageLimits = Schema.Struct({
  maxRunning: MaxRunning,
  monthlyBudgetUsd: MonthlyBudget,
  monthlyHours: MonthlyHours,
  rates: ProviderRates,
});

export const Ok = Schema.Struct({ ok: Schema.Literal(true) });

export const Email = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, { message: "must be an email address" }),
  Schema.isMaxLength(320, { message: "is at most 320 characters" }),
);

export const PhoneNotifications = Schema.Struct({
  status: Schema.Literals(["off", "asking", "on", "failed"]),
  sentTo: Schema.NullOr(Schema.String),
  code: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Timestamp),
  problem: Schema.NullOr(Schema.String),
});
