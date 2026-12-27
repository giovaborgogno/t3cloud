# 30. Reach threads inside a sandbox

Accepted.

## Context

A subagent, a delegated task or a side chat has a thread of its own in T3 Code, but it
lives in the sandbox of the thread that started it. t3cloud knew only the threads it had
launched, so opening a subagent failed with "Could not load this thread".

## Decision

- t3cloud records the ID of every other thread a sandbox lists, next to the thread the
  sandbox belongs to, and sends requests for it to that sandbox.
- T3 Code derives these IDs, so two sandboxes can hold the same one, and a sandbox can
  claim any ID. A thread t3cloud launched always wins, and an inner thread is looked up only
  among the sandboxes of the person who asks.
- Inner threads are not listed in the sidebar and go with the thread they belong to.

## Consequences

- Threads in a sandbox from before this change open once the sandbox is connected again.
- Only the outer thread's conversation is saved. Opening an inner thread wakes the sandbox,
  and an inner thread is lost when the sandbox is.
- Another machine's link still reaches only the threads t3cloud launched.
