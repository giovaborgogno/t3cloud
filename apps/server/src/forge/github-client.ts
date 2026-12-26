import { errorText } from "@t3cloud/contract";
import type { Fleet } from "../core/fleet.ts";
import { projectsOf } from "../core/projects.ts";
import { ownerKey, type Owner, type Services } from "../core/services.ts";
import { type Nodes, nodesOf } from "./github-json.ts";

type ForgeFailure = "unauthenticated" | "unsupported" | "no-project" | "not-found" | "rate-limited" | "failed";

export class ForgeError extends Error {
  constructor(readonly kind: ForgeFailure, message: string, readonly repository?: string) {
    super(message);
  }
}

export interface ForgeProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly host: string;
  readonly provider: string;
  readonly repository: string;
}

export interface Account {
  readonly key: string;
  readonly token: string;
  readonly login: string;
  readonly id: string;
}

export const GITHUB_HOST = "github.com";
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const ACCOUNT_TTL_MS = 5 * 60_000;
const READ_TTL_MS = 15_000;
const MAX_READS = 2_000;
const LIST_LIMIT = 30;
const SEARCHES_PER_REQUEST = 10;

type Refusal = { message?: unknown; errors?: unknown } | null;

function refusalOf(body: Refusal) {
  const reasons = (Array.isArray(body?.errors) ? body.errors : [])
    .map((error: unknown) => (typeof error === "string" ? error : (error as Refusal)?.message))
    .filter((reason) => typeof reason === "string" && reason);
  const message = reasons.length ? reasons.join(". ") : body?.message;
  return typeof message === "string" ? message.slice(0, 300) : "";
}

type GraphError = { message: string; type?: string; path?: Array<string | number> };
const hidesReviewer = ({ type, path }: GraphError) => type === "FORBIDDEN" && path?.at(-1) === "requestedReviewer";
export type Graph<T> = { data: T; errors: GraphError[] };
export type Page = { pageInfo: { hasNextPage: boolean; endCursor: string | null } };

export interface RepositorySearch {
  readonly fields: string;
  readonly queryFor: (repository: string) => string;
  readonly limit?: number;
  readonly cursors?: Readonly<Record<string, string>>;
}

export class GitHubClient {
  private readonly accounts = new Map<string, { at: number; login: string; id: string; token: string }>();
  private readonly reads = new Map<string, Promise<unknown>>();

  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
  ) {}

  get requirement() {
    return `Connect your GitHub account in t3cloud: ${this.svc.config.publicUrl}/credentials`;
  }

  async projects(owner: Owner): Promise<ForgeProject[]> {
    return (await projectsOf(this.svc, owner.organizationId)).flatMap(({ id, title, workspaceRoot, repositoryIdentity: identity }) => (identity ? [{
      id, title, workspaceRoot,
      host: new URL(identity.locator.remoteUrl).host,
      provider: identity.provider ?? "unknown",
      repository: identity.displayName,
    }] : []));
  }

  async project(owner: Owner, input: { projectId: string; repository: string; host?: string }) {
    const projects = await this.projects(owner);
    if (!projects.some((project) => project.id === input.projectId)) throw new ForgeError("no-project", "That project is not one of your environments.", input.repository);
    const same = projects.filter((project) =>
      project.repository.toLowerCase() === input.repository.toLowerCase() && project.host === (input.host ?? project.host).toLowerCase());
    const found = same.find((project) => project.id === input.projectId) ?? same[0];
    if (!found) throw new ForgeError("no-project", `No environment has the repository ${input.repository}.`, input.repository);
    if (found.host !== GITHUB_HOST || !REPOSITORY.test(found.repository)) throw new ForgeError("unsupported", `t3cloud does not read ${found.host} yet.`);
    return found;
  }

  async account(owner: Owner, expectedId?: string): Promise<Account> {
    const token = await this.fleet.github.tokenFor(owner).catch((error) => {
      throw new ForgeError("unauthenticated", errorText(error));
    });
    if (!token) throw new ForgeError("unauthenticated", this.requirement);
    const key = ownerKey(owner);
    let known = this.accounts.get(key);
    if (!known || known.token !== token || Date.now() - known.at > ACCOUNT_TTL_MS) {
      const { data } = await this.graph<{ viewer: { login: string; databaseId: number } }>(token, "query{viewer{login databaseId}}", {});
      known = { at: Date.now(), login: data.viewer.login, id: String(data.viewer.databaseId), token };
      this.accounts.set(key, known);
    }
    if (expectedId !== undefined && expectedId !== known.id) throw new ForgeError("failed", "This belongs to another GitHub account than the one connected in t3cloud.");
    return { key, token, login: known.login, id: known.id };
  }

  accountIfConnected(owner: Owner) {
    return this.account(owner).catch((error) => {
      if (error instanceof ForgeError && error.kind === "unauthenticated") return null;
      throw error;
    });
  }

  async search<Row extends { number: number }>(account: Account, projects: readonly ForgeProject[], { fields, queryFor, limit = LIST_LIMIT, cursors }: RepositorySearch) {
    const first = Math.min(limit, 100);
    const rows: Array<{ project: ForgeProject; row: Row }> = [];
    const errors: Array<{ projectId: string; projectTitle: string; message: string }> = [];
    const nextCursors: Record<string, string> = {};
    const asked = projects.filter((project) => !cursors || cursorKey(project) in cursors);
    await inChunks(asked, SEARCHES_PER_REQUEST, async (chunk) => {
      const variables = Object.fromEntries(chunk.flatMap((project, index) => [
        [`q${index}`, queryFor(project.repository)], [`a${index}`, cursors?.[cursorKey(project)] ?? null],
      ]));
      const query = `query(${chunk.map((_, index) => `$q${index}:String!,$a${index}:String`).join(",")}){${chunk
        .map((_, index) => `r${index}:search(type:ISSUE,first:${first},query:$q${index},after:$a${index}){pageInfo{hasNextPage endCursor}nodes{${fields}}}`).join(" ")}}`;
      const answer = await this.read(account, [query, variables], () =>
        this.graph<Record<string, (Page & Nodes<Row>) | null>>(account.token, query, variables, true));
      for (const [index, project] of chunk.entries()) {
        const found = answer.data[`r${index}`];
        if (!found) {
          const message = answer.errors.find((error) => error.path?.[0] === `r${index}`)?.message ?? "GitHub did not list this repository.";
          errors.push({ projectId: project.id, projectTitle: project.title, message });
          continue;
        }
        rows.push(...nodesOf<Row>(found).filter((row) => row.number).map((row) => ({ project, row })));
        if (found.pageInfo.hasNextPage && found.pageInfo.endCursor) nextCursors[cursorKey(project)] = found.pageInfo.endCursor;
      }
    });
    return { rows, errors, nextCursors };
  }

  async react(token: string, subjectId: string, content: string, reacted: boolean) {
    await this.graph(token,
      `mutation($id:ID!,$content:ReactionContent!){${reacted ? "addReaction" : "removeReaction"}(input:{subjectId:$id,content:$content}){clientMutationId}}`, { id: subjectId, content });
  }

  read<T>(account: Account, what: unknown, load: () => Promise<T>): Promise<T> {
    const key = `${account.key}\u0000${JSON.stringify(what)}`;
    const known = this.reads.get(key);
    if (known) return known as Promise<T>;
    if (this.reads.size >= MAX_READS) this.reads.clear();
    const value = load();
    const drop = () => void (this.reads.get(key) === value && this.reads.delete(key));
    this.reads.set(key, value);
    setTimeout(drop, READ_TTL_MS).unref();
    value.catch(drop);
    return value;
  }

  forget(owner: Owner) {
    const prefix = `${ownerKey(owner)}\u0000`;
    for (const key of this.reads.keys()) if (key.startsWith(prefix)) this.reads.delete(key);
  }

  private async send(token: string, path: string, init: Parameters<Fleet["github"]["send"]>[2]) {
    const response = await this.fleet.github.send(path, token, init).catch(() => {
      throw new ForgeError("failed", "GitHub could not be reached.");
    });
    if (response.ok) return response;
    const message = refusalOf(await response.json().catch(() => null));
    if (response.status === 401) throw new ForgeError("unauthenticated", `GitHub refused the connected account. ${this.requirement}`);
    if (response.status === 429 || (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(message))))
      throw new ForgeError("rate-limited", "GitHub's rate limit is used up. Try again later.");
    if (response.status === 404) throw new ForgeError("not-found", "GitHub has no such thing, or the connected account can't see it.");
    throw new ForgeError("failed", message ? `GitHub: ${message}` : `GitHub answered ${response.status}.`);
  }

  async rest<T>(token: string, path: string, init: { method?: string; body?: object } = {}): Promise<T> {
    const response = await this.send(token, path, init);
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  async graph<T>(token: string, query: string, variables: Record<string, unknown>, tolerant = false): Promise<Graph<T>> {
    const response = await this.send(token, "/graphql", { body: { query, variables } });
    const { data, errors = [] } = (await response.json()) as { data?: T | null; errors?: GraphError[] };
    if (errors.some((error) => error.type === "RATE_LIMITED")) throw new ForgeError("rate-limited", "GitHub's rate limit is used up. Try again later.");
    const refusals = errors.filter((error) => !hidesReviewer(error));
    if (data && (tolerant || !refusals.length)) return { data, errors };
    const first = refusals[0];
    if (first?.type === "NOT_FOUND") throw new ForgeError("not-found", "GitHub has no such thing, or the connected account can't see it.");
    throw new ForgeError("failed", first ? `GitHub: ${first.message.slice(0, 300)}` : "GitHub gave an empty answer.");
  }
}

const cursorKey = ({ repository }: ForgeProject) => `${GITHUB_HOST} ${repository.toLowerCase()}`;

export const oncePerRepository = (projects: readonly ForgeProject[]) =>
  [...Map.groupBy(projects, ({ repository }) => repository.toLowerCase()).values()].map((same) => same[0]!);

export const quoted = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

export const searchWords = (query: string | undefined) => (query ?? "").split(/\s+/).filter(Boolean).map(quoted);

export const repositoryPath = (repository: string) => `/repos/${repository.split("/").map(encodeURIComponent).join("/")}`;

export const ownerAndName = (repository: string) => {
  const [owner, name] = repository.split("/");
  return { owner: owner!, name: name! };
};

export async function inChunks<T, R>(items: readonly T[], size: number, run: (chunk: T[]) => Promise<R>) {
  const chunks: T[][] = [];
  for (let at = 0; at < items.length; at += size) chunks.push(items.slice(at, at + size));
  return Promise.all(chunks.map(run));
}
