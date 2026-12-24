import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IssueOperationError, IssueTrackerKind, IssueUnavailableError } from "@t3tools/contracts/issue";
import { PullRequestDiffInput, PullRequestDiffResult, PullRequestOperationError, PullRequestUnavailableError } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { Fleet } from "../core/fleet.ts";
import type { Owner, Services } from "../core/services.ts";
import { ForgeError, GitHubClient } from "../forge/github-client.ts";
import { Issues } from "../forge/issues.ts";
import { PullRequests } from "../forge/pull-requests.ts";

type Call = (owner: Owner, input: never) => unknown;

const UNEXPECTED = "t3cloud could not finish that. Try again.";

function pullRequestError(operation: string, error: ForgeError | null) {
  switch (error?.kind) {
    case "unauthenticated":
      return new PullRequestUnavailableError({ reason: "cli-unauthenticated", provider: SourceControlProviderKind.make("github"), requirement: error.message });
    case "unsupported":
      return new PullRequestUnavailableError({ reason: "provider-unsupported" });
    case "no-project":
      return new PullRequestUnavailableError({ reason: "repository-without-project", ...(error.repository ? { repository: error.repository } : {}) });
    case "not-found":
      return new PullRequestOperationError({ operation, detail: error.message, reason: "not-found" });
    default:
      return new PullRequestOperationError({ operation, detail: error?.message || UNEXPECTED });
  }
}

function issueError(operation: string, error: ForgeError | null) {
  switch (error?.kind) {
    case "unauthenticated":
      return new IssueUnavailableError({ reason: "unauthenticated", tracker: IssueTrackerKind.make("github") });
    case "unsupported":
      return new IssueUnavailableError({ reason: "tracker-unsupported" });
    case "not-found":
    case "rate-limited":
      return new IssueOperationError({ operation, detail: error.message, reason: error.kind });
    default:
      return new IssueOperationError({ operation, detail: error?.message || UNEXPECTED });
  }
}

export class Forge {
  private readonly pullRequests: PullRequests;
  private readonly issues: Issues;

  constructor(svc: Services, fleet: Fleet) {
    const github = new GitHubClient(svc, fleet);
    this.pullRequests = new PullRequests(github);
    this.issues = new Issues(github);
  }

  private find(method: string) {
    const [area, operation = ""] = method.split(".");
    const service = area === "pullRequests" ? this.pullRequests : area === "issues" ? this.issues : null;
    if (!service || operation === "constructor" || !Object.hasOwn(Object.getPrototypeOf(service), operation)) return null;
    const call = (service as unknown as Record<string, Call>)[operation]!;
    return { operation, run: call.bind(service), toError: area === "issues" ? issueError : pullRequestError };
  }

  answer(owner: Owner, method: string, payload: unknown): unknown {
    if (method === "pullRequests.subscribeRefreshes")
      return this.pullRequests.subscribeRefreshes(owner, (payload as { scoped?: boolean }).scoped === true);
    const found = this.find(method);
    if (!found) return null;
    return Effect.tryPromise({
      try: async () => (await found.run(owner, payload as never)) ?? null,
      catch: (error) => {
        if (!(error instanceof ForgeError)) console.error(`[t3cloud] ${method} failed`, error);
        return found.toError(found.operation, error instanceof ForgeError ? error : null);
      },
    });
  }

  async diff(owner: Owner, body: unknown): Promise<{ status: number; body: unknown }> {
    const input = Schema.decodeUnknownOption(Schema.toCodecJson(PullRequestDiffInput))(body);
    if (input._tag === "None") return { status: 400, body: { _tag: "HttpApiSchemaError", message: "Invalid pull request." } };
    const answer = await Effect.runPromise(Effect.result(this.answer(owner, "pullRequests.diff", input.value) as Effect.Effect<never, PullRequestOperationError>));
    if (answer._tag === "Success") return { status: 200, body: Schema.encodeUnknownSync(Schema.toCodecJson(PullRequestDiffResult))(answer.success) };
    const failure = Schema.toCodecJson(Schema.Union([PullRequestUnavailableError, PullRequestOperationError]));
    return { status: 503, body: Schema.encodeUnknownSync(failure)(answer.failure) };
  }
}
