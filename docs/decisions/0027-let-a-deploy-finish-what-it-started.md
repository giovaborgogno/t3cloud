# 27. Let a deploy finish the threads it was starting

Accepted. Changes how [decision 16](0016-rejoin-running-sandboxes-after-a-restart.md) treats
sandboxes that never got a thread.

## Context

On Railway the new server starts while the old one still answers. At startup it removed every
sandbox without a T3 token, believing nobody was preparing it. The old server was, so a deploy
killed the sandboxes of the threads being started. The old server then stopped without waiting for
its own launches. That left:

- threads that said "starting" or had no sandbox, forever;
- launches that failed with a provider's error;
- a sandbox running with no record of it, because its row was written after the provider made it.

## Decision

- On SIGTERM the server finishes the launches in progress, for up to 75 seconds, before it closes
  its connections. `railway.json` and the Compose file allow 120 seconds for the whole stop.
- A new server leaves unfinished sandboxes alone until they are ten minutes old. Then it removes them.
- A sandbox gets its T3 token in the database when its thread moves in. No token means that no
  thread ever ran there. A thread that never ran and has no conversation is deleted after ten
  minutes, as when its launch fails.
- The row of a sandbox is written before the provider makes it, and the sandbox carries the row's id as a
  label. A row without an address is looked up by that label, so only this server's sandboxes match.

## Consequences

- After a crash, a sandbox being prepared runs for ten minutes more than before.
- A launch that takes longer than 75 seconds after a deploy is still lost, and its message has to
  be sent again.
- A deploy still fails the builds that are running.
