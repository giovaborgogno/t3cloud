# 23. Run schedules on the server

Accepted.

## Context

T3 Code runs scheduled tasks inside its own server. In t3cloud that server lives in a sandbox that
sleeps, so a schedule saved there would not run. The list T3 Code asks for was always empty.

## Decision

t3cloud keeps scheduled tasks in Postgres, per organization and person, and runs them itself. The
title and the prompt are sealed with the organization's key.

- A run takes the path a person's launch and message take in the gateway, with the same checks of
  membership, project, thread owner and provider. The message carries T3's `scheduledTaskId`, so the
  sandbox knows nobody typed it.
- The server claims an occurrence in one transaction that also moves the task to its next one. Two
  servers, or two ticks, cannot run the same occurrence.
- A run has fixed command, message and thread ids, stored before anything starts. After a restart, a
  run whose thread never started begins again in a clean thread. A run whose thread did start sends
  its message again with the same command id, and T3 ignores the second copy.
- Times follow T3. The contract carries no time zone, so a time of day is in the server's zone and the
  list names it. A time of day more than ten minutes late is skipped and recorded as missed. Late
  intervals and dates run once. If the server moves to another zone, the next run keeps its wall time.
- While the last message of a task still waits in its thread's queue, the next occurrences are skipped.
- A run counts as sent when the sandbox accepts the message. How the agent's turn ends comes later,
  from the shell updates the server already receives. A date is removed after its turn completes.
- At most four runs start at once, and a person has at most 100 tasks.

Webhook schedules are refused. T3's have signatures, filters, templates, replay keys, rate limits and
a delivery log, and saving one without them would run something other than what the person set up. A
command before each run is refused too: T3 runs it on the machine of the server, which here is shared.

## Agents that make schedules

An agent's `schedule_task` tool writes to the T3 server of its own sandbox. t3cloud can read that list
with `scheduledTasks.subscribe`, but does not copy it. A copy would outlive the sandbox and start new
ones that cost money, on the word of code in a sandbox, and decision 13 says a person approves that.
The agent could also no longer change or remove its task with the tool that made it. The way in is an
operation of t3cloud's own, which agents reach through its MCP server and which asks in the chat.

## Consequences

- Runs can start up to ten seconds late, and later when more than four are due together.
- A deployment in a container usually runs in UTC. `TZ` changes it.
- Deleting a thread deletes the tasks that send to it, as T3 does.
- A schedule an agent makes inside a sandbox still runs only while that sandbox is awake.
