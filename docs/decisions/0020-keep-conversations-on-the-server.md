# 20. Keep conversations on the server

Accepted.

## Context

A thread's conversation lived only in its sandbox. Reading a sleeping thread woke it, which takes
seconds and costs money, and moving over a thread in the sidebar was enough to do it. When a
provider lost or expired a sandbox, the conversation went with it.

## Decision

t3cloud saves a copy when a run finishes, every five minutes during a long run, and before sleep.
It is compressed and sealed with the organization's key, and it is deleted with the thread.

While a thread sleeps, or once its sandbox is gone, the gateway answers from that copy. When the
thread wakes, an open reader goes on with the live events after the copy's sequence. The calls T3
Code makes by itself when it opens a thread get an answer that is already known, or wait. What each
method does is in `inventory.json` under `whileAsleep`. Without a copy, reading wakes the sandbox.

## Consequences

- Anything the person does, such as sending a message or opening a file, still wakes the sandbox,
  so the wait moves from opening a thread to the first action in it.
- Images in a conversation and its older pages are still in the sandbox, so loading them wakes it.
- A sandbox lost in the middle of a run loses what happened after the last save.
- Conversations now take room in Postgres. A copy over 64 MB keeps only its recent part.
- Whoever holds the master key can read saved conversations, as with every other sealed value.
