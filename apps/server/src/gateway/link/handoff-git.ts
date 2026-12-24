import type { Fleet } from "../../core/fleet.ts";
import { shellQuote } from "../../sandbox/shell-quote.ts";
import { LinkFailure } from "./failure.ts";

const COMMIT = /^[0-9a-f]{40,64}$/;
const HANDOFF_ID = /^[A-Za-z0-9_-]{1,128}$/;
const BRANCH = /^(?![-/.])[^\s\x00-\x1f\x7f~^:?*[\\]{1,255}$/;
const MOVED_BRANCH = "t3code/moved/";
const REFUSAL = "t3cloud-refusal: ";
const APPLY_TIMEOUT_MS = 5 * 60_000;

export interface HandedOffWork {
  readonly handoffId: string;
  readonly branch: string | null;
  readonly tip: string;
  readonly snapshot: string;
  readonly subagentBranches: readonly { readonly branch: string; readonly commit: string }[];
}

const GIT_ENVIRONMENT = `set -eu
export GIT_LFS_SKIP_SMUDGE=1 GIT_TERMINAL_PROMPT=0
work() { git -c core.hooksPath=/dev/null -c submodule.recurse=false -c filter.lfs.smudge= -c filter.lfs.process= -c filter.lfs.required=false "$@"; }
refuse() { printf '%s%s\\n' ${shellQuote(REFUSAL)} "$1" >&2; exit 3; }`;

const valid = (work: HandedOffWork) =>
  HANDOFF_ID.test(work.handoffId) &&
  COMMIT.test(work.tip) &&
  COMMIT.test(work.snapshot) &&
  (work.branch === null || BRANCH.test(work.branch)) &&
  work.subagentBranches.every(({ branch, commit }) => branch.startsWith(MOVED_BRANCH) && BRANCH.test(branch) && COMMIT.test(commit));

function applyScript(repository: string, bundlePath: string, work: HandedOffWork) {
  const ref = (name: string) => shellQuote(`refs/t3code/handoff/${work.handoffId}/${name}`);
  const { tip, snapshot } = work;
  const branch = work.branch === null ? null : shellQuote(work.branch);
  return `${GIT_ENVIRONMENT}
bundle=${shellQuote(bundlePath)}
cd ${shellQuote(repository)}
tidy() { rm -f "$bundle"; for ref in ${ref("snapshot")} ${ref("index")} ${ref("branches")}; do work update-ref -d "$ref" 2>/dev/null || true; done; }
trap tidy EXIT
complete() { work bundle verify "$bundle" >/dev/null 2>&1; }
if ! complete; then
  for remote in $(git remote); do
    work fetch -q --no-recurse-submodules "$remote" >&2 || true
    if complete; then break; fi
  done
  complete || refuse 'This checkout lacks the commits the handoff builds on, even after fetching. Push the branch where it came from, then hand off again.'
fi
sent() { [ -n "$(work bundle list-heads "$bundle" "$1" 2>/dev/null)" ]; }
for ref in ${ref("snapshot")} ${ref("index")} ${ref("branches")}; do
  if sent "$ref"; then work fetch -q --no-tags --no-recurse-submodules "$bundle" "+$ref:$ref"; fi
done
lineage() { work rev-list --parents -n 1 "$1" 2>/dev/null; }
[ "$(lineage ${ref("snapshot")})" = '${snapshot} ${tip}' ] || refuse 'The bundle does not hold the work it was sent with.'
index=${tip}
if sent ${ref("index")}; then
  index=$(work rev-parse ${ref("index")})
  [ "$(lineage "$index")" = "$index ${tip}" ] || refuse 'The staged changes were not made on the commit they were sent with.'
fi
submodules() { work ls-tree -r --full-tree "$1" | grep '^160000' || true; }
[ "$(submodules ${tip})" = "$(submodules ${snapshot})" ] || refuse 'This move changes a Git submodule, which t3cloud cannot carry. Commit and push the submodule change, then hand off again.'
${work.subagentBranches.map(({ branch: name, commit }) => `case " $(lineage ${ref("branches")}) " in *' ${commit} '*) ;; *) refuse 'The bundle does not hold the subagent work it was sent with.' ;; esac
work branch -q -f ${shellQuote(name)} ${commit}`).join("\n")}
${branch === null
    ? `work checkout -q --force --detach ${tip}`
    : `work check-ref-format --branch ${branch} >/dev/null || refuse 'The branch name is not valid.'
work checkout -q --force --no-track -B ${branch} ${tip}
work branch -q --set-upstream-to=origin/${branch} 2>/dev/null || true`}
if [ -n "$(work ls-tree --name-only ${snapshot})" ]; then
  work checkout -q --no-overlay --ignore-skip-worktree-bits ${snapshot} -- .
fi
work read-tree "$index"
work update-index -q --refresh >/dev/null || true
`;
}

function baseScript(repository: string, baseRef: string | null, branch: string | null) {
  const target = '"$base"';
  return `${GIT_ENVIRONMENT}
cd ${shellQuote(repository)}
${baseRef === null ? "base=HEAD" : `wanted=${shellQuote(baseRef)}
for remote in $(git remote); do work fetch -q --no-recurse-submodules "$remote" >&2 || true; done
base=$(work rev-parse --verify -q "refs/remotes/$wanted^{commit}" || work rev-parse --verify -q "refs/remotes/origin/$wanted^{commit}" || work rev-parse --verify -q "$wanted^{commit}") || refuse "There is no $wanted in this environment's repository."`}
work checkout -q --force --no-track ${branch === null ? `--detach ${target}` : `-B ${shellQuote(branch)} ${target}`}
`;
}

type Workshop = Awaited<ReturnType<Fleet["workshop"]>>;

async function runGit(workshop: Workshop, script: string) {
  const environment = shellQuote(`${workshop.root}/env`);
  const result = await workshop.run(`{ [ ! -f ${environment} ] || . ${environment}; }; bash -c ${shellQuote(script)}`, APPLY_TIMEOUT_MS);
  if (result.exitCode === 0) return;
  const refusal = result.stderr.split("\n").find((line) => line.startsWith(REFUSAL));
  if (!refusal) console.error("[t3cloud] could not prepare a linked thread's checkout", result.stderr.slice(-2000));
  throw new LinkFailure("invalid_request", refusal?.slice(REFUSAL.length) ?? "Git could not check out that work in the sandbox.");
}

export async function applyHandedOffWork(fleet: Fleet, threadId: string, repository: string, bundle: Uint8Array<ArrayBuffer>, work: HandedOffWork) {
  if (!valid(work)) throw new LinkFailure("invalid_request", "The Git work of this move is not described in a way t3cloud accepts.");
  const workshop = await fleet.workshop(threadId);
  const bundlePath = `${workshop.root}/handoff.bundle`;
  await workshop.write(bundlePath, bundle);
  await runGit(workshop, applyScript(repository, bundlePath, work));
}

export async function checkOutBase(fleet: Fleet, threadId: string, repository: string, baseRef: string | null, branch: string | null) {
  if ([baseRef, branch].some((name) => name !== null && !BRANCH.test(name))) throw new LinkFailure("invalid_request", "That is not a branch name.");
  await runGit(await fleet.workshop(threadId), baseScript(repository, baseRef, branch));
}
