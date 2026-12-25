# 15. Stay awake for background work

Accepted.

## Context

t3cloud paused a sandbox once its thread had no active run for the environment's idle time. An
agent often ends its reply while subagents, a test suite or a build still run, and expects to be
woken by the result. After five minutes the sandbox was paused with that work inside, and nothing
went on until the person wrote again. Where sleep keeps only files, the work was lost.

T3 Code already knows about this work. It shows such a thread as Waiting, and lists the work in
the thread's `pendingBackgroundTasks`.

## Decision

A thread that T3 Code shows as Waiting for background work is not idle. t3cloud follows T3's own
rule: subagents and background tasks hold the thread, and a command or a monitor holds it only
when the agent said it awaits it.

## Consequences

- A development server left running does not keep a sandbox awake, because the agent does not
  await it.
- Work that hangs keeps its sandbox awake, and paid for, until someone stops it. T3 Code ends some
  stalled work by itself, but not all of it.
- If T3 changes which work holds a thread, `waitsForBackgroundWork` has to follow.
