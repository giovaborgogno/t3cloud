# 23. Run scheduled tasks on the server

Accepted.

## Context

T3 Code runs scheduled tasks on its own server. For a cloud thread, that
server sleeps with the sandbox. A task stored there can’t wake the thread or
start a new sandbox.

## Decision

Keep scheduled tasks in Postgres and run them from t3cloud. Each task belongs
to a person in an organization. Encrypt its title and prompt with the
organization’s key.

- Launch threads and send messages through the same gateway as a person.
  Check membership, project, thread ownership and provider availability.
  Include `scheduledTaskId` so T3 Code can identify a scheduled message.
- Claim a run and advance its next due time in one transaction. This prevents
  two checks from claiming the same run.
- Store command, message and thread IDs before starting. After a restart,
  retry an unfinished launch in a clean thread. If the launch succeeded,
  resend the message with the same command ID so T3 Code can ignore duplicates.
- Use the server’s time zone for times of day and include that zone in the
  task list. T3 Code’s contract has no time zone field on individual tasks.
  If the server changes zones, keep the scheduled local time when possible.
- Skip a time of day missed by more than ten minutes. Run overdue intervals
  and one-time tasks once. Skip repeat runs while the previous message is queued.
- Record a message as sent when the sandbox accepts it. Follow the thread’s
  updates to record how the agent’s turn ends. Remove a one-time task after
  its scheduled run succeeds.

Refuse webhook triggers. Matching T3 Code would require signatures, filters,
templates, replay protection, rate limits and a delivery log. Also refuse
commands before a run. T3 Code would execute them on the shared server.

## Tasks created by agents

An agent’s `schedule_task` tool writes to the T3 Code server in its sandbox.
We could read those tasks through `scheduledTasks.subscribe`, but copying them
to t3cloud would let sandbox code start paid work without
[approval](0013-agents-manage-t3cloud-and-ask-in-the-chat.md). The agent’s
tool couldn’t edit or remove the copy either.

Leave those tasks in the sandbox. A future t3cloud operation for agents would
need to ask for approval in the chat.

## Consequences

- The server checks every ten seconds. People take turns starting runs, up
  to 16 at once across the server and four per person. Runs started by hand
  don’t count against these limits.
- After ten minutes, the server marks a run that hasn’t started as failed.
  If a new thread arrives later, the server deletes it without sending the prompt.
- Each person can save up to 100 tasks per organization.
- Containers usually use UTC. Set `TZ` on the server to change the time zone.
- Deleting a thread deletes tasks that send messages to it.
- Tasks created with the agent’s tool run only while its sandbox is awake.
