# 28. List threads while their sandbox starts

Accepted.

## Context

The sidebar showed a thread once the T3 server in its sandbox reported it. T3 Code
hides a draft from the sidebar as soon as it is sent and expects the server to list
the thread. Until the sandbox was up, which can take a minute, the thread was in
neither place, and leaving it left no way back.

## Decision

- t3cloud lists a thread as soon as its launch is accepted, from the title, model and
  modes in the launch, with the status `preparing`. What the sandbox reports replaces it.
- It has no message time until the sandbox reports one. T3 Code takes that time to mean
  the message was saved, and lets go of the draft it would restore after a failed start.
- Reading or writing the thread waits until it exists in the sandbox. T3 Code treats a
  thread its server does not know as deleted.
- The entry is held in memory. A restart ends the launch, so there is nothing to list.
- A start that fails removes the thread from the list.

A thread moved from another machine is listed when its conversation has arrived, as before.

## Consequences

- Opening a thread that is still starting shows it loading, not its first message, on
  any device that did not send it.
- A launch that would not fit T3's schema is not listed early, because one bad entry
  would break the whole list.
