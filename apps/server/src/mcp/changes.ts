import { isDeepStrictEqual } from "node:util";
import { normalizeRepositoryUrl, SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { AnyOperation, environmentsCreate, environmentsGet, environmentsUpdate, InputOf, OutputOf } from "@t3cloud/contract";
import type { Handlers } from "../api/handlers.ts";
import { diffLines } from "../core/diff.ts";
import type { Actor } from "../core/services.ts";

type Environment = OutputOf<typeof environmentsGet>;
type Recipe = Pick<Environment, "name" | "setupScript" | "repositories" | "network" | "variables">
  & Partial<Pick<Environment, "providers" | "system" | "resources" | "idleMinutes" | "sandboxProvider">>;
type Change = Partial<InputOf<typeof environmentsCreate>> & Partial<InputOf<typeof environmentsUpdate>>;

const EMPTY: Recipe = { name: "", setupScript: "", repositories: [], network: { mode: "full", hosts: [], packageManagers: true }, variables: [] };
const HIDDEN = /^(value|apiKey)$/;
const SIGNS = { added: "+", removed: "-", same: " " } as const;

const plain = (value: unknown) => (typeof value === "string" && !/[\p{Cc}]/u.test(value) ? value : JSON.stringify(value));
const hostName = (provider: Environment["sandboxProvider"] | undefined) => (provider ? SANDBOX_PROVIDERS[provider].name : provider === null ? "the default" : undefined);
const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function listChange(title: string, before: readonly string[], after: readonly string[]) {
  const lines = [
    ...before.filter((item) => !after.includes(item)).map((item) => `- ${item}`),
    ...after.filter((item) => !before.includes(item)).map((item) => `+ ${item}`),
  ];
  return lines.length ? [[title, ...lines].join("\n")] : [];
}

function variableChange(before: Recipe["variables"], after: NonNullable<Change["variables"]>) {
  const current = new Map(before.map((variable) => [variable.name, variable]));
  const kept = new Set(after.map(({ name }) => name));
  const lines = [
    ...before.filter(({ name }) => !kept.has(name)).map(({ name }) => `- ${name}`),
    ...after.flatMap(({ name, value, secret }) => {
      const old = current.get(name);
      if (old && old.secret === secret && (value === undefined || (!secret && value === old.value))) return [];
      const sign = old ? "~" : "+";
      return [secret ? `${sign} ${name} (secret)` : `${sign} ${name}=${plain(value ?? "")}`];
    }),
  ];
  return lines.length ? [["Variables:", ...lines].join("\n")] : [];
}

const repositoryLine = ({ url, ref, folder }: { url: string; ref?: string | null; folder?: string }) =>
  plain([normalizeRepositoryUrl(url), ref ? `at ${ref}` : "", folder ? `in ${folder}` : ""].filter(Boolean).join(" "));

function repositoryChange(before: Recipe["repositories"], after: NonNullable<Change["repositories"]>) {
  const named = after.map((repository) => {
    const url = normalizeRepositoryUrl(repository.url);
    return { ...repository, folder: repository.folder ?? before.find((old) => old.url === url)?.folder };
  });
  return listChange("Repositories:", before.map(repositoryLine), named.map(repositoryLine));
}

function recipeChanges(before: Recipe, change: Change) {
  const script = change.setupScript === undefined ? [] : diffLines(before.setupScript, change.setupScript).filter(({ kind }) => kind !== "same");
  const { network } = change;
  const setting = (title: string, old: unknown, next: unknown) =>
    next === undefined || isDeepStrictEqual(old, next) ? [] : [`${title}: ${old === undefined ? "" : `${plain(old)} → `}${plain(next)}`];
  return [
    ...(before.name ? setting("Name", before.name, change.name) : []),
    ...(script.length ? [["Setup script:", ...script.map(({ kind, text }) => `${SIGNS[kind]} ${text}`)].join("\n")] : []),
    ...(change.repositories ? repositoryChange(before.repositories, change.repositories) : []),
    ...(change.variables ? variableChange(before.variables, change.variables) : []),
    ...(network ? [
      ...setting("Network", before.network.mode, network.mode),
      ...listChange("Allowed hosts:", before.network.hosts, network.hosts),
      ...setting("Package registries allowed", before.network.packageManagers, network.packageManagers),
    ] : []),
    ...setting("Agents", before.providers, change.providers),
    ...setting("Sandbox provider", hostName(before.sandboxProvider), hostName(change.sandboxProvider)),
    ...setting("System", before.system, change.system),
    ...setting("Size", before.resources, change.resources),
    ...setting("Minutes before sleeping", before.idleMinutes, change.idleMinutes),
  ];
}

export async function describeChange(handlers: Handlers, actor: Actor, op: AnyOperation, input: Record<string, unknown>): Promise<string> {
  const environment = () => handlers["environments.get"](actor, { id: String(input.id ?? input.environmentId) });
  const thread = async () => plain((await handlers["threads.get"](actor, { id: String(input.id) })).title ?? "Untitled thread");
  switch (op.id) {
    case "environments.create":
      return [`Create the environment ${plain(input.name)}?`, ...recipeChanges(EMPTY, input as Change)].join("\n\n");
    case "environments.update": {
      const current = await environment();
      const changes = recipeChanges(current, input as Change);
      return [`Change the environment ${plain(current.name)}?`, ...(changes.length ? changes : ["Nothing in it changes. It only builds again."])].join("\n\n");
    }
    case "environments.delete": {
      const { name, threads } = await environment();
      return `Delete the environment ${plain(name)}, with its builds, its secrets and ${counted(threads, "thread")}? It can't be undone.`;
    }
    case "environments.setUpWithAgent":
      return `Start a thread where an agent sets up the environment ${plain((await environment()).name)}?`;
    case "builds.start":
      return `Rebuild the environment ${plain((await environment()).name)}?`;
    case "threads.delete":
      return `Delete the thread ${await thread()}, with its sandbox and history? It can't be undone.`;
    case "threads.sleep":
      return `Put the thread ${await thread()} to sleep?`;
    case "threads.wake":
      return `Wake the thread ${await thread()}?`;
    default:
      return [`${op.summary}?`, ...Object.entries(input).map(([name, value]) => `${name}: ${HIDDEN.test(name) ? "(hidden)" : plain(value)}`)].join("\n");
  }
}
