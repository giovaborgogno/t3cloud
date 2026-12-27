# 29. Kill one command rather than stall every agent

Accepted.

## Context

Where a sandbox has systemd for its user, T3 limits the memory its agents share. On a
16 GB machine they are slowed down from 10 GB and a process is killed at 12 GB. T3 only
sets the first limit when the machine has swap, and has no setting for it.

Instabox machines have both systemd and 4 GB of swap. Once several agents ran tests and
linters at the same time, the swap filled and Linux held them all at 10 GB. They never
reached 12 GB, so nothing was killed and nothing advanced. One thread was stuck like that
for more than 15 minutes. Sleeping did not help, because Instabox keeps the memory.

We tried it on a 16 GB Instabox machine, with a stand-in for an agent that runs three
commands of up to 5.5 GB each:

| | With swap | Without swap |
|---|---|---|
| Processes killed | 0 in 109 seconds | 1, after 3 seconds |
| A small command of another agent | 13 seconds once, then unfinished after 20 | 0.07 to 0.5 seconds |
| The agent that ran the commands | alive, stalled | alive |

## Decision

Just before T3 starts, t3cloud turns swap off if the sandbox has systemd for its user. T3
then sets only the limit that kills. The check looks at the sandbox, not at a list of
providers, so it covers any provider that has or adds systemd.

Elsewhere swap stays on. T3 sets no limits there, and swap gives the agents more room.

It runs at every start of T3 and not in an environment's build, because a machine turns
its swap on again when it boots.

## Consequences

- A command that needs too much memory fails and its agent sees it. T3 keeps the agent
  itself running when Linux kills one of its commands.
- Agents lose the swap. Work that used to finish slowly between 10 and 16 GB can now fail.
- Threads that were already running keep the old behavior until their T3 restarts.
- If swap can't be turned off, T3 starts anyway and its log says so.
