# 20. Keep conversations on the server

Accepted.

## Context

Reading a thread used to wake its sandbox. Even moving the pointer over a
thread in the sidebar could start a sandbox and incur charges. If the provider
removed the sandbox, the conversation went with it.

## Decision

Save a copy in Postgres when a run ends, about every five minutes during long
runs and before the sandbox sleeps. Compress the copy, encrypt it with the
organization’s key and delete it with the thread.

The gateway serves the saved conversation while the sandbox sleeps or after
it’s gone. When the sandbox wakes, an open reader picks up live events after
the saved sequence number. The `whileAsleep` entries in `inventory.json` tell
the gateway which requests it can answer locally and which must wait.

## Consequences

- Opening a thread with no saved copy still wakes the sandbox. Otherwise the
  first action that needs the sandbox, such as sending a message, wakes it.
- Images and requests for older pages still go to the sandbox.
- If t3cloud can’t fetch older messages, it saves the newest ones, keeps the
  last full copy from the same event log and tries again at the next save.
- If someone uses an idle thread during the save, its sandbox stays awake.
- If a sandbox disappears during a run, the last copy can be missing recent work.
- Postgres needs room for conversations. If the full response exceeds 64 MiB,
  t3cloud keeps only the recent part.
- Anyone with both the database and the master key can read saved conversations.
