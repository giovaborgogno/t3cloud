import { shellQuote } from "../shell-quote.ts";

export const STILL_RUNNING = 75;

export interface BytesRead {
  readonly stdout: number;
  readonly stderr: number;
}

export function startJob(dir: string) {
  const job = `echo $$ >${dir}/pid; bash ${dir}/run >${dir}/stdout 2>${dir}/stderr </dev/null; echo $? >${dir}/exit.next; mv ${dir}/exit.next ${dir}/exit`;
  return `mkdir -m 700 ${dir} && cat >${dir}/run && touch ${dir}/stdout ${dir}/stderr && setsid -f bash -c ${shellQuote(job)} </dev/null >/dev/null 2>&1`;
}

export function followJob(dir: string, read: BytesRead, forMs: number) {
  const follow = (stream: keyof BytesRead) => `tail -s 0.1 --pid=$watch -c +${read[stream] + 1} -f ${stream}`;
  return [
    `cd ${dir} || exit ${STILL_RUNNING}`,
    `end=$((SECONDS + ${Math.ceil(forMs / 1000)}))`,
    "( while [ ! -e exit ] && [ $SECONDS -lt $end ]; do sleep 0.1; done; [ -e exit ] ) & watch=$!",
    `${follow("stdout")} & out=$!`,
    `${follow("stderr")} >&2 & err=$!`,
    "wait $out $err",
    `wait $watch || exit ${STILL_RUNNING}`,
    "code=$(cat exit)",
    `[ "$code" = ${STILL_RUNNING} ] || { cd / && rm -rf ${dir}; }`,
    "exit $code",
  ].join("\n");
}

export const jobState = (dir: string) => `if [ -e ${dir}/exit ]; then cat ${dir}/exit; elif [ -d ${dir} ]; then echo running; else echo gone; fi`;

export const killJob = (dir: string) => `kill -KILL -- -"$(cat ${dir}/pid)" 2>/dev/null; rm -rf ${dir}`;
