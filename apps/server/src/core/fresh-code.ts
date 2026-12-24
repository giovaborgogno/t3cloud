import { shellQuote } from "../sandbox/shell-quote.ts";

const PINNED = /^[0-9a-f]{7,40}$/i;
const MOVED = "t3cloud:moved";

export interface Checkout {
  readonly path: string;
  readonly ref: string | null;
}

const inEach = (checkouts: readonly Checkout[], script: string) =>
  `${checkouts.map(({ path }) => `( cd ${shellQuote(path)} && branch=$(git symbolic-ref -q --short HEAD) && ${script} ) &`).join(" ")} wait`;

export const followsABranch = ({ ref }: Pick<Checkout, "ref">) => !ref || !PINNED.test(ref);

export const fetchCommand = (checkouts: readonly Checkout[]) =>
  inEach(checkouts, `git fetch -q origin "+refs/heads/$branch:refs/remotes/origin/$branch"`);

export const fastForwardCommand = (checkouts: readonly Checkout[]) =>
  inEach(checkouts, [
    "before=$(git rev-parse HEAD)",
    `git merge -q --ff-only "refs/remotes/origin/$branch"`,
    `{ [ "$before" = "$(git rev-parse HEAD)" ] || { echo ${MOVED}; git submodule -q update --recursive; }; }`,
  ].join(" && "));

export const movedForward = (output: string) => output.includes(MOVED);
