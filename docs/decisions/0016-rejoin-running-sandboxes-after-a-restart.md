# 16. Rejoin running sandboxes after a restart

Accepted.

## Context

A sandbox keeps running while t3cloud restarts, which every deploy does. The new server didn't
connect to it until someone opened the thread, and ten minutes later it paused every sandbox
nobody had opened. An agent working alone was cut off by a deploy.

## Decision

At startup t3cloud connects again to the sandboxes that were running, a few at a time. From there
the usual rule decides which ones are idle. One it can't reach is tried again after ten minutes,
and paused if that fails too. One its provider already paused is recorded as asleep, not resumed.

## Consequences

- A deploy starts the idle time of every running thread again.
- A sandbox out of reach still gets paused, so nothing runs up cost unseen. If its agent was
  working, that work stops.
- The old and the new server can both be connected to a sandbox for a moment.
