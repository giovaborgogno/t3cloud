import * as Schema from "effect/Schema";
import { operation } from "./operation.ts";
import {
  Account,
  ApiKey,
  Build,
  BuildSummary,
  Connection,
  Credential,
  Email,
  Environment,
  EnvironmentSummary,
  Id,
  MaxRunning,
  Month,
  MonthlyBudget,
  MonthlyHours,
  Name,
  Network,
  Ok,
  PhoneNotifications,
  ProviderKind,
  ProviderRates,
  RepositoryInput,
  Resources,
  SandboxProvider,
  SandboxProviderChoice,
  SandboxProviderOut,
  SetupScript,
  Thread,
  Usage,
  UsageLimits,
  VariableInput,
  VariableName,
} from "./schemas.ts";

const IdInput = Schema.Struct({ id: Id });

export const accountGet = operation({
  id: "account.get",
  summary: "Show who you are signed in as and your organization",
  description:
    "Returns the signed-in person, the organization the call acts on, which sandbox provider is the default and whether it has a key, and the largest sandbox that account may run.",
  method: "GET",
  path: "/account",
  input: Schema.Struct({}),
  output: Account,
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

const AccountPart = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]{1,128}$/));

export const accountSetSandboxKey = operation({
  id: "account.setSandboxKey",
  summary: "Set the sandbox provider key that sandboxes run on",
  description:
    "Stores the organization's key for a sandbox provider, encrypted, and makes that provider the default, where every environment that doesn't choose its own runs. With makeDefault false it keeps the current default and only makes the provider available to environments; the first key is always the default. Existing threads stay where they are. The key is checked with the provider before it is saved and can never be read back. The provider defaults to e2b. Vercel also needs teamId and projectId, and Buddy needs workspace.",
  method: "POST",
  path: "/account/sandbox-key",
  input: Schema.Struct({
    apiKey: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(512)),
    provider: Schema.optionalKey(SandboxProvider),
    teamId: Schema.optionalKey(AccountPart),
    projectId: Schema.optionalKey(AccountPart),
    workspace: Schema.optionalKey(AccountPart),
    makeDefault: Schema.optionalKey(Schema.Boolean),
  }),
  output: Ok,
  permission: "organization:admin",
  cli: { args: ["apiKey"] },
  mcp: { idempotent: true },
});

export const accountSandboxProviders = operation({
  id: "account.sandboxProviders",
  summary: "List the sandbox providers t3cloud can use",
  description: "Lists every sandbox provider with what it needs, the sizes it offers, what it cannot do, whether your organization has a key for it and which one is the default.",
  method: "GET",
  path: "/account/sandbox-providers",
  input: Schema.Struct({}),
  output: Schema.Array(SandboxProviderOut),
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const accountUseSandboxProvider = operation({
  id: "account.useSandboxProvider",
  summary: "Make a sandbox provider that already has a key the default",
  description:
    "Every environment that doesn't choose its own provider is built again on this one, and its new threads run there. Existing threads stay on the provider they started on.",
  method: "POST",
  path: "/account/sandbox-provider",
  input: Schema.Struct({ provider: SandboxProvider }),
  output: Ok,
  permission: "organization:admin",
  cli: { args: ["provider"] },
  mcp: { idempotent: true },
});

export const apiKeysList = operation({
  id: "apiKeys.list",
  summary: "List your API keys",
  description: "Lists your personal API keys by name and first characters. Keys are shown only when created.",
  method: "GET",
  path: "/api-keys",
  input: Schema.Struct({}),
  output: Schema.Array(ApiKey),
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const apiKeysCreate = operation({
  id: "apiKeys.create",
  summary: "Create a personal API key",
  description:
    "Creates an API key that acts as you in this organization. Use it as T3CLOUD_API_KEY for the CLI, or as a bearer token for the MCP server at /t3cloud/mcp. The key is returned once.",
  method: "POST",
  path: "/api-keys",
  input: Schema.Struct({ name: Name }),
  output: Schema.Struct({ id: Id, key: Schema.String }),
  permission: "organization:write",
  cli: { args: ["name"] },
  mcp: false,
});

export const apiKeysDelete = operation({
  id: "apiKeys.delete",
  summary: "Delete an API key",
  description: "Deletes one of your API keys. Anything using it stops working at once.",
  method: "DELETE",
  path: "/api-keys/{id}",
  input: IdInput,
  output: Ok,
  permission: "organization:write",
  cli: { args: ["id"] },
  mcp: { destructive: true, idempotent: true },
});

export const credentialsList = operation({
  id: "credentials.list",
  summary: "List credentials by name",
  description:
    "Lists the credentials agents and git use (CLAUDE_CODE_OAUTH_TOKEN, OPENAI_API_KEY, GITHUB_TOKEN and any other). Values are write-only and never returned.",
  method: "GET",
  path: "/credentials",
  input: Schema.Struct({}),
  output: Schema.Array(Credential),
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const credentialsSet = operation({
  id: "credentials.set",
  summary: "Add or replace a credential",
  description:
    "Stores a credential under a variable name, encrypted. Every thread gets it as an environment variable when it starts. ANTHROPIC_API_KEY, OPENAI_API_KEY and OPENROUTER_API_KEY stay on the server when sandboxes can reach it: threads get a token instead. Setting an existing name replaces its value.",
  method: "POST",
  path: "/credentials",
  input: Schema.Struct({
    name: VariableName,
    value: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(32_768)),
  }),
  output: Credential,
  permission: "organization:write",
  cli: { args: ["name", "value"] },
  mcp: { idempotent: true },
});

export const credentialsDelete = operation({
  id: "credentials.delete",
  summary: "Remove a credential",
  description: "Removes a credential. Threads already running keep the value they started with, except for model API keys kept on the server, which stop working at once.",
  method: "DELETE",
  path: "/credentials/{name}",
  input: Schema.Struct({ name: VariableName }),
  output: Ok,
  permission: "organization:write",
  cli: { args: ["name"] },
  mcp: { destructive: true, idempotent: true },
});

export const environmentsList = operation({
  id: "environments.list",
  summary: "List environments",
  description:
    "Lists environments with their repositories, latest build and how many threads they have and how many are awake.",
  method: "GET",
  path: "/environments",
  input: Schema.Struct({}),
  output: Schema.Array(EnvironmentSummary),
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const environmentsGet = operation({
  id: "environments.get",
  summary: "Show an environment",
  description:
    "Returns an environment's whole recipe. Secret variables come back with a null value; their values are write-only. `id` may be the environment's id or its name.",
  method: "GET",
  path: "/environments/{id}",
  input: IdInput,
  output: Environment,
  permission: "organization:read",
  cli: { args: ["id"] },
  mcp: { readOnly: true },
});

const EnvironmentFields = {
  repositories: Schema.optionalKey(Schema.Array(RepositoryInput).check(Schema.isMaxLength(20))),
  setupScript: Schema.optionalKey(SetupScript),
  network: Schema.optionalKey(Network),
  providers: Schema.optionalKey(Schema.Array(ProviderKind)),
  variables: Schema.optionalKey(Schema.Array(VariableInput).check(Schema.isMaxLength(200))),
  idleMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))),
  resources: Schema.optionalKey(Resources),
  sandboxProvider: Schema.optionalKey(SandboxProviderChoice),
};

export const environmentsCreate = operation({
  id: "environments.create",
  summary: "Create an environment and start its first build",
  description:
    "Creates an environment from a recipe: repositories (zero or more), network, setup script, variables and secrets, agent providers, and the sandbox provider it runs on. Only the name is required. The first build starts at once; poll builds.get to follow it.",
  method: "POST",
  path: "/environments",
  input: Schema.Struct({ name: Name, ...EnvironmentFields }),
  output: Environment,
  permission: "organization:write",
  cli: { args: ["name"] },
  mcp: {},
});

export const environmentsUpdate = operation({
  id: "environments.update",
  summary: "Change an environment and rebuild it",
  description:
    "Changes any part of an environment's recipe. Fields left out keep their value. A secret sent without a value keeps its stored value. Changing the recipe starts a new build; threads that already exist keep their sandbox. Changing the sandbox provider without a size picks the nearest size the new one offers.",
  method: "PATCH",
  path: "/environments/{id}",
  input: Schema.Struct({ id: Id, name: Schema.optionalKey(Name), ...EnvironmentFields }),
  output: Environment,
  permission: "organization:write",
  cli: { args: ["id"] },
  mcp: { idempotent: true },
});

export const environmentsDelete = operation({
  id: "environments.delete",
  summary: "Delete an environment, its threads and their sandboxes",
  description:
    "Deletes an environment with every thread, sandbox, snapshot and secret it has. The default environment cannot be deleted, even after a rename.",
  method: "DELETE",
  path: "/environments/{id}",
  input: IdInput,
  output: Ok,
  permission: "organization:write",
  cli: { args: ["id"] },
  mcp: { destructive: true, idempotent: true },
});

export const environmentsSetUpWithAgent = operation({
  id: "environments.setUpWithAgent",
  summary: "Start a thread where an agent works out an environment's setup",
  description:
    "Starts a T3 Code thread in the environment and asks its agent to get the project running and add what it needs to the environment. The environment needs a repository, a ready build and a connected agent. The agent asks in that thread before it changes anything.",
  method: "POST",
  path: "/environments/{id}/agent-setup",
  input: IdInput,
  output: Schema.Struct({ threadId: Id }),
  permission: "organization:write",
  cli: { args: ["id"] },
  mcp: {},
});

export const buildsList = operation({
  id: "builds.list",
  summary: "List an environment's builds",
  description: "Lists an environment's builds, newest first.",
  method: "GET",
  path: "/environments/{environmentId}/builds",
  input: Schema.Struct({ environmentId: Id }),
  output: Schema.Array(BuildSummary),
  permission: "organization:read",
  cli: { args: ["environmentId"] },
  mcp: { readOnly: true },
});

export const buildsGet = operation({
  id: "builds.get",
  summary: "Show a build",
  description: "Returns a build's status, error and the providers it found.",
  method: "GET",
  path: "/builds/{id}",
  input: IdInput,
  output: Build,
  permission: "organization:read",
  cli: { args: ["id"] },
  mcp: { readOnly: true },
});

export const buildsLogs = operation({
  id: "builds.logs",
  summary: "Read a build's log after a cursor",
  description:
    "Returns the build's log lines after `after` (0 for the start) and the cursor to pass next time. Poll it with builds.get until the build ends.",
  method: "GET",
  path: "/builds/{id}/logs",
  input: Schema.Struct({ id: Id, after: Schema.optionalKey(Schema.Int) }),
  output: Schema.Struct({
    lines: Schema.Array(Schema.Struct({ sequence: Schema.Int, text: Schema.String, at: Schema.String })),
    cursor: Schema.Int,
    done: Schema.Boolean,
  }),
  permission: "organization:read",
  cli: { args: ["id"] },
  mcp: { readOnly: true },
});

export const buildsStart = operation({
  id: "builds.start",
  summary: "Rebuild an environment",
  description:
    "Starts a build of the environment's current recipe. If a build is already queued or running, returns that one instead.",
  method: "POST",
  path: "/environments/{environmentId}/builds",
  input: Schema.Struct({ environmentId: Id }),
  output: Build,
  permission: "organization:write",
  cli: { args: ["environmentId"] },
  mcp: { idempotent: true },
});

export const connectionsCreate = operation({
  id: "connections.create",
  summary: "Make a link that connects T3 Code to t3cloud",
  description:
    "Returns a one-time pairing link, valid for 10 minutes. Open it in T3 Code (or app.t3.codes) on the device to connect; every environment then shows up as projects.",
  method: "POST",
  path: "/connections",
  input: Schema.Struct({}),
  output: Schema.Struct({
    pairingUrl: Schema.String,
    hostedUrl: Schema.String,
    host: Schema.String,
    code: Schema.String,
    expiresAt: Schema.String,
  }),
  permission: "organization:write",
  cli: {},
  mcp: {},
});

export const connectionsList = operation({
  id: "connections.list",
  summary: "List connected T3 Code apps and machines",
  description: "Lists the T3 Code apps you paired and the machines you linked that have not been revoked.",
  method: "GET",
  path: "/connections",
  input: Schema.Struct({}),
  output: Schema.Array(Connection),
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const connectionsRevoke = operation({
  id: "connections.revoke",
  summary: "Disconnect a T3 Code app",
  description: "Revokes a connection. The app loses access at once.",
  method: "DELETE",
  path: "/connections/{id}",
  input: IdInput,
  output: Ok,
  permission: "organization:write",
  cli: { args: ["id"] },
  mcp: { destructive: true, idempotent: true },
});

export const threadsList = operation({
  id: "threads.list",
  summary: "List threads and their sandboxes",
  description:
    "Lists threads with their title and the state of their sandbox. Messages are not stored by t3cloud; they live in the thread's sandbox.",
  method: "GET",
  path: "/threads",
  input: Schema.Struct({ environmentId: Schema.optionalKey(Id) }),
  output: Schema.Array(Thread),
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const threadsGet = operation({
  id: "threads.get",
  summary: "Show a thread and its sandbox",
  description: "Returns a thread's metadata and its sandbox's state, last wake and last error.",
  method: "GET",
  path: "/threads/{id}",
  input: IdInput,
  output: Thread,
  permission: "organization:read",
  cli: { args: ["id"] },
  mcp: { readOnly: true },
});

export const threadsSleep = operation({
  id: "threads.sleep",
  summary: "Put a thread's sandbox to sleep",
  description: "Pauses the thread's sandbox now. Its disk is kept; the next message wakes it.",
  method: "POST",
  path: "/threads/{id}/sleep",
  input: IdInput,
  output: Thread,
  permission: "organization:write",
  cli: { args: ["id"] },
  mcp: { idempotent: true },
});

export const threadsWake = operation({
  id: "threads.wake",
  summary: "Wake a thread's sandbox",
  description: "Resumes the thread's sandbox and waits until its T3 server answers.",
  method: "POST",
  path: "/threads/{id}/wake",
  input: IdInput,
  output: Thread,
  permission: "organization:write",
  cli: { args: ["id"] },
  mcp: { idempotent: true },
});

const SignInProvider = Schema.Literals(["codex", "claudeAgent"]);

const SignInState = Schema.Struct({
  phase: Schema.Literals(["starting", "waiting", "verifying", "succeeded", "failed", "cancelled", "unauthenticated"]),
  flowId: Schema.optionalKey(Id),
  url: Schema.optionalKey(Schema.String),
  deviceCode: Schema.optionalKey(Schema.String),
  expiresAt: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});

export const providersList = operation({
  id: "providers.list",
  summary: "List personal provider connections",
  description: "Shows which providers can sign in automatically in your new threads.",
  method: "GET",
  path: "/providers",
  input: Schema.Struct({}),
  output: Schema.Struct({ enabled: Schema.Boolean, connected: Schema.Array(SignInProvider) }),
  permission: "organization:read",
  cli: {},
  mcp: false,
});

export const providersAuth = operation({
  id: "providers.auth",
  summary: "Manage a personal provider login for new threads",
  description: "Run the official CLI in a private temporary directory on the server. Only Claude takes a one-time code. Disconnect stops future use and renewal.",
  method: "POST",
  path: "/providers/auth",
  input: Schema.Struct({
    provider: SignInProvider,
    action: Schema.Literals(["start", "poll", "complete", "cancel", "disconnect"]),
    flowId: Schema.optionalKey(Id),
    code: Schema.optionalKey(Schema.String),
  }),
  output: SignInState,
  permission: "organization:write",
  cli: {},
  mcp: false,
});

export const threadsDelete = operation({
  id: "threads.delete",
  summary: "Delete a thread and its sandbox",
  description: "Deletes the thread's sandbox and the thread. Its history is lost.",
  method: "DELETE",
  path: "/threads/{id}",
  input: IdInput,
  output: Ok,
  permission: "organization:write",
  cli: { args: ["id"] },
  mcp: { destructive: true, idempotent: true },
});

export const githubStatus = operation({
  id: "github.status",
  summary: "Show your GitHub connection",
  description: "Returns the GitHub App, personal login and installation settings for this account.",
  method: "GET",
  path: "/github",
  input: Schema.Struct({}),
  output: Schema.Struct({
    app: Schema.NullOr(Schema.String),
    login: Schema.NullOr(Schema.String),
    manageUrl: Schema.NullOr(Schema.String),
    visibility: Schema.Literals(["private", "public"]),
  }),
  permission: "organization:read",
  cli: {},
  mcp: false,
});

export const githubAuth = operation({
  id: "github.auth",
  summary: "Connect GitHub for your environments",
  description: "Register a GitHub App, install it, authorize your account for all accessible repositories, or disconnect.",
  method: "POST",
  path: "/github/auth",
  input: Schema.Struct({
    action: Schema.Literals(["register", "install", "identify", "complete", "disconnect"]),
    organization: Schema.optionalKey(Schema.String),
    state: Schema.optionalKey(Schema.String),
    code: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    url: Schema.optionalKey(Schema.String),
    manifest: Schema.optionalKey(Schema.String),
  }),
  permission: "organization:write",
  cli: {},
  mcp: false,
});

export const repositoriesAvailable = operation({
  id: "repositories.available",
  summary: "List available GitHub repositories",
  description:
    "Lists repositories available to your GitHub App or manual GITHUB_TOKEN.",
  method: "GET",
  path: "/repositories",
  input: Schema.Struct({ query: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(
    Schema.Struct({ fullName: Schema.String, url: Schema.String, private: Schema.Boolean, defaultBranch: Schema.String }),
  ),
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const notificationsGet = operation({
  id: "notifications.get",
  summary: "Show your phone notifications",
  description:
    "Returns whether your phone gets a notification when one of your threads finishes, fails or needs you. While t3cloud waits for you to add it in T3 Code, it also returns the code to compare.",
  method: "GET",
  path: "/notifications",
  input: Schema.Struct({}),
  output: PhoneNotifications,
  permission: "organization:read",
  cli: {},
  mcp: false,
});

export const notificationsTurnOn = operation({
  id: "notifications.turnOn",
  summary: "Turn on phone notifications",
  description:
    "Asks T3 Connect to let t3cloud notify the phones of the T3 account with this email. Approve it in T3 Code if it shows the same code. T3 Connect gets the thread's title, state and model and the environment's name, never your messages, and cannot reach t3cloud.",
  method: "POST",
  path: "/notifications",
  input: Schema.Struct({ email: Email }),
  output: PhoneNotifications,
  permission: "organization:read",
  cli: { args: ["email"] },
  mcp: false,
});

export const notificationsTurnOff = operation({
  id: "notifications.turnOff",
  summary: "Turn off phone notifications",
  description: "Stops notifications and deletes t3cloud's access to T3 Connect. The machine stays listed in T3 Connect until you remove it there.",
  method: "DELETE",
  path: "/notifications",
  input: Schema.Struct({}),
  output: Ok,
  permission: "organization:read",
  cli: {},
  mcp: false,
});

export const notificationsTest = operation({
  id: "notifications.test",
  summary: "Send a test notification to your phone",
  description: "Sends one notification and returns how many phones T3 Connect sent it to.",
  method: "POST",
  path: "/notifications/test",
  input: Schema.Struct({}),
  output: Schema.Struct({ phones: Schema.Int }),
  permission: "organization:read",
  cli: {},
  mcp: false,
});

export const usageGet = operation({
  id: "usage.get",
  summary: "Show what sandboxes used in a month",
  description:
    "Returns the hours sandboxes ran in a calendar month (UTC) and what they cost, as an estimate: totals, by environment, by provider, and your threads that used the most. Builds and sandboxes prepared ahead count too. The month defaults to the current one.",
  method: "GET",
  path: "/usage",
  input: Schema.Struct({ month: Schema.optionalKey(Month) }),
  output: Usage,
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const usageLimits = operation({
  id: "usage.limits",
  summary: "Show the organization's sandbox limits and rates",
  description: "Returns how many sandboxes may run at once, the monthly budget and hours, and the rates that replace a provider's list price. Null means no limit.",
  method: "GET",
  path: "/usage/limits",
  input: Schema.Struct({}),
  output: UsageLimits,
  permission: "organization:read",
  cli: {},
  mcp: { readOnly: true },
});

export const usageSetLimits = operation({
  id: "usage.setLimits",
  summary: "Limit how many sandboxes run and what they may cost",
  description:
    "Changes the limits sent and keeps the rest. Null removes a limit. At a limit t3cloud refuses to start, wake or build, and never stops an agent that is working. The budget uses estimates and leaves out providers with no known price; monthlyHours covers every provider. The rates sent replace all the ones there.",
  method: "PATCH",
  path: "/usage/limits",
  input: Schema.Struct({
    maxRunning: Schema.optionalKey(MaxRunning),
    monthlyBudgetUsd: Schema.optionalKey(MonthlyBudget),
    monthlyHours: Schema.optionalKey(MonthlyHours),
    rates: Schema.optionalKey(ProviderRates),
  }),
  output: UsageLimits,
  permission: "organization:admin",
  cli: {},
  mcp: false,
});

export const operations = [
  accountGet,
  accountSetSandboxKey,
  accountSandboxProviders,
  accountUseSandboxProvider,
  apiKeysList,
  apiKeysCreate,
  apiKeysDelete,
  credentialsList,
  credentialsSet,
  credentialsDelete,
  environmentsList,
  environmentsGet,
  environmentsCreate,
  environmentsUpdate,
  environmentsDelete,
  environmentsSetUpWithAgent,
  buildsList,
  buildsGet,
  buildsLogs,
  buildsStart,
  connectionsCreate,
  connectionsList,
  connectionsRevoke,
  threadsList,
  threadsGet,
  threadsSleep,
  threadsWake,
  providersList,
  providersAuth,
  threadsDelete,
  githubStatus,
  githubAuth,
  repositoriesAvailable,
  notificationsGet,
  notificationsTurnOn,
  notificationsTurnOff,
  notificationsTest,
  usageGet,
  usageLimits,
  usageSetLimits,
] as const;

export type AnyOperation = (typeof operations)[number];
