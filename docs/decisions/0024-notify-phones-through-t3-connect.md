# 24. Send phone notifications through T3 Connect

Accepted.

## Context

T3 Code sends phone notifications through T3 Connect. The T3 Code server in
a sandbox has no connection to that service. People who closed their laptops
could miss a question or the end of a run.

We considered Web Push from the t3cloud web app. That would require a second
app on the phone and, on iOS, adding it to the Home Screen. Tapping the
notification wouldn’t open the thread in T3 Code.

## Decision

Have t3cloud ask to join the person’s T3 account for notifications only.
Request `agent_activity_notifications` and set `managedTunnelsEnabled` to
`false`. Report a loopback endpoint and keep `/api/connect/*` denied. The
connection gives T3 Connect no way to open or change threads.

- Each person opts in with their T3 account email, compares the codes and
  approves the request in T3 Code. The server contacts T3 Connect only after
  the request. It stores a masked address and needs no T3 account token.
- Each person has a signing key. T3 Connect uses the environment ID and key
  together, so people can share the server’s environment ID and receive
  separate notifications. Encrypt the key and publishing credential with
  the organization’s key.
- Send the thread ID, title, status, model, environment name and time. Omit
  message text. A title can still reveal what the person asked.
- Use thread updates to detect requests for input or approval, completions
  and failures. Wait five seconds before reporting an end in case another
  message starts a run.
- Identify each notification by the run or request that triggered it. Store
  the ID and encrypted payload before sending. Reuse the same proof ID when
  retrying so T3 Connect can recognize a duplicate. Resume pending deliveries
  after a restart.

Keep these operations out of MCP. Otherwise an agent could direct thread
titles to someone else’s account.

## Consequences

- T3 Connect is an external dependency. Check compatibility on T3 Code upgrades.
  A rate limit can delay notifications for everyone on the server. A prolonged
  outage can exhaust the retries.
- A Live Activity won’t show ongoing work. Subagents don’t send their own
  notifications. A parent thread can still ask for input on background work.
- Archived threads, side chats and workflow steps send nothing. Delegated or
  settled runs send no end notification. Completed runs also stay quiet when
  stopped, snoozed, marked quiet or still waiting for background work.
- Turning notifications off deletes the publishing credential but retains the
  signing key. T3 Connect keeps the link until the person removes the machine.
  Two people on one server can’t use the same T3 account for notifications.
- Changing `T3CLOUD_URL` changes the environment ID. Each person needs to
  reconnect to T3 Connect.
