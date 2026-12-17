import {
  DEFAULT_RESOURCES,
  Resources,
  environmentsCreate,
  environmentsUpdate,
  Folder,
  Host,
  Name,
  ProviderKinds,
  RepositoryInput,
  RepositoryUrl,
  SetupScript,
  VariableName,
  type Environment,
  type InputOf,
} from "@berth/contract";
import { problem } from "./validate.ts";

export type ProviderKind = (typeof ProviderKinds)[number];
type EnvironmentValue = (typeof Environment)["Type"];

export const providerLabels: Record<ProviderKind, { name: string; detail: string }> = {
  claudeAgent: { name: "Claude Code", detail: "Uses CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY" },
  codex: { name: "Codex", detail: "Uses OPENAI_API_KEY" },
  opencode: { name: "OpenCode", detail: "Uses the keys of the models you pick in it" },
};

export interface RepositoryDraft {
  readonly key: string;
  readonly url: string;
  readonly ref: string;
  readonly folder: string;
}

export interface VariableDraft {
  readonly key: string;
  readonly name: string;
  readonly value: string;
  readonly secret: boolean;
  readonly stored: boolean;
}

export interface Draft {
  readonly name: string;
  readonly repositories: readonly RepositoryDraft[];
  readonly setupScript: string;
  readonly network: { readonly mode: "full" | "limited"; readonly hosts: string; readonly packageManagers: boolean };
  readonly variables: readonly VariableDraft[];
  readonly providers: readonly ProviderKind[];
  readonly resources: { readonly cpus: string; readonly memoryGb: string; readonly diskGb: string };
}

const resourceText = (resources: { cpus: number; memoryGb: number; diskGb: number }) => ({
  cpus: String(resources.cpus),
  memoryGb: String(resources.memoryGb),
  diskGb: String(resources.diskGb),
});

const resourceValue = (draft: Draft) => ({
  cpus: Number(draft.resources.cpus),
  memoryGb: Number(draft.resources.memoryGb),
  diskGb: Number(draft.resources.diskGb),
});

const resourceLimits = [
  { key: "cpus", label: "vCPUs", max: 32 },
  { key: "memoryGb", label: "Memory", max: 128 },
  { key: "diskGb", label: "Free disk", max: 200 },
] as const;

function resourcesProblem(draft: Draft) {
  for (const limit of resourceLimits) {
    const value = Number(draft.resources[limit.key]);
    if (!Number.isInteger(value) || value < 1 || value > limit.max) return `${limit.label} must be a whole number from 1 to ${limit.max}`;
  }
  return problem(Resources, resourceValue(draft));
}

let counter = 0;
export const newKey = () => `row-${++counter}`;

export function emptyDraft(): Draft {
  return {
    name: "",
    repositories: [],
    setupScript: "",
    network: { mode: "full", hosts: "", packageManagers: true },
    variables: [],
    providers: ["claudeAgent", "codex"],
    resources: resourceText(DEFAULT_RESOURCES),
  };
}

export function draftFrom(environment: EnvironmentValue): Draft {
  return {
    name: environment.name,
    repositories: environment.repositories.map((repository) => ({
      key: repository.id,
      url: repository.url,
      ref: repository.ref ?? "",
      folder: repository.folder,
    })),
    setupScript: environment.setupScript,
    network: {
      mode: environment.network.mode,
      hosts: environment.network.hosts.join("\n"),
      packageManagers: environment.network.packageManagers,
    },
    variables: environment.variables.map((variable) => ({
      key: `variable-${variable.name}`,
      name: variable.name,
      value: variable.value ?? "",
      secret: variable.secret,
      stored: variable.secret,
    })),
    providers: [...environment.providers],
    resources: resourceText(environment.resources),
  };
}

export function hostsOf(draft: Draft) {
  return draft.network.hosts
    .split(/[\s,]+/)
    .map((host) => host.trim())
    .filter(Boolean);
}

function recipe(draft: Draft) {
  return {
    repositories: draft.repositories.map((repository) => ({
      url: repository.url.trim(),
      ref: repository.ref.trim() || null,
      ...(repository.folder.trim() ? { folder: repository.folder.trim() } : {}),
    })),
    setupScript: draft.setupScript,
    network: { mode: draft.network.mode, hosts: hostsOf(draft), packageManagers: draft.network.packageManagers },
    variables: draft.variables.map((variable) =>
      variable.secret && variable.stored && variable.value === ""
        ? { name: variable.name.trim(), secret: true }
        : { name: variable.name.trim(), secret: variable.secret, value: variable.value },
    ),
    providers: [...draft.providers],
    resources: resourceValue(draft),
  };
}

export function createInput(draft: Draft): InputOf<typeof environmentsCreate> {
  return { name: draft.name.trim(), ...recipe(draft) };
}

export function updateInput(id: string, draft: Draft): InputOf<typeof environmentsUpdate> {
  return { id, name: draft.name.trim(), ...recipe(draft) };
}

export interface DraftProblems {
  readonly name: string | null;
  readonly repositories: Record<string, { url?: string; ref?: string; folder?: string }>;
  readonly hosts: string | null;
  readonly setupScript: string | null;
  readonly variables: Record<string, { name?: string; value?: string }>;
  readonly providers: string | null;
  readonly resources: string | null;
  readonly count: number;
}

export function check(draft: Draft): DraftProblems {
  let count = 0;
  const note = <T>(value: T | null | undefined) => {
    if (value) count++;
    return value ?? undefined;
  };
  const name = note(problem(Name, draft.name.trim())) ?? null;
  const repositories: DraftProblems["repositories"] = {};
  for (const repository of draft.repositories) {
    const url = note(problem(RepositoryUrl, repository.url.trim()));
    const ref = repository.ref.trim()
      ? note(problem(RepositoryInput, { url: "owner/name", ref: repository.ref.trim() })?.replace(/ at .*$/, ""))
      : undefined;
    const folder = repository.folder.trim() ? note(problem(Folder, repository.folder.trim())) : undefined;
    if (url || ref || folder) repositories[repository.key] = { url, ref, folder };
  }
  const badHost = hostsOf(draft).find((host) => problem(Host, host));
  const hosts = draft.network.mode === "limited" && badHost ? note(`${badHost} ${problem(Host, badHost)}`) ?? null : null;
  const setupScript = note(problem(SetupScript, draft.setupScript)) ?? null;
  const variables: DraftProblems["variables"] = {};
  const names = new Map<string, number>();
  for (const variable of draft.variables) names.set(variable.name.trim(), (names.get(variable.name.trim()) ?? 0) + 1);
  for (const variable of draft.variables) {
    const nameProblem =
      problem(VariableName, variable.name.trim()) ?? ((names.get(variable.name.trim()) ?? 0) > 1 ? "is used twice" : null);
    const valueProblem = variable.secret && !variable.stored && variable.value === "" ? "needs a value" : null;
    if (nameProblem || valueProblem) variables[variable.key] = { name: note(nameProblem), value: note(valueProblem) };
  }
  const providers = draft.providers.length === 0 ? note("Pick at least one provider") ?? null : null;
  const resources = note(resourcesProblem(draft)) ?? null;
  return { name, repositories, hosts, setupScript, variables, providers, resources, count };
}

export function parseDotEnv(text: string) {
  const rows: Array<{ name: string; value: string }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2]!;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    rows.push({ name: match[1]!, value });
  }
  return rows;
}

export function summaries(draft: Draft) {
  const hosts = hostsOf(draft);
  const secrets = draft.variables.filter((variable) => variable.secret).length;
  const plain = draft.variables.length - secrets;
  const lines = draft.setupScript.trim() ? draft.setupScript.trim().split("\n").length : 0;
  return {
    network:
      draft.network.mode === "full"
        ? "Full internet"
        : `Limited · ${hosts.length === 1 ? "1 host" : `${hosts.length} hosts`}${draft.network.packageManagers ? " and package managers" : ""}`,
    setupScript: lines === 0 ? "Not set" : lines === 1 ? "1 line" : `${lines} lines`,
    variables:
      draft.variables.length === 0
        ? "None"
        : [plain ? `${plain} ${plain === 1 ? "variable" : "variables"}` : null, secrets ? `${secrets} ${secrets === 1 ? "secret" : "secrets"}` : null]
            .filter(Boolean)
            .join(", "),
    resources: `${draft.resources.cpus} vCPUs · ${draft.resources.memoryGb} GB memory · ${draft.resources.diskGb} GB disk`,
    providers: draft.providers.length === 0 ? "None" : draft.providers.map((provider) => providerLabels[provider].name).join(", "),
  };
}
