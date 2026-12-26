# 21. Estimate sandbox costs and limit usage

Accepted.

## Context

Providers bill for builds and prepared sandboxes as well as threads. They have
no common billing API. The keys t3cloud uses to run sandboxes may not grant
access to invoices. A limit must also work when several threads start together.

## Decision

Keep a record in Postgres of each period a sandbox runs, its size and its
provider. Keep the record after the thread or environment is deleted.

- Count time up to the last confirmation that a sandbox was running. If it
  still runs after a server restart, include the downtime. If it stopped
  while the server was down, end the period at the last confirmation.
- Estimate cost from hours, sandbox size and the provider’s list price or the
  organization’s custom rates. Record a source and date for each list price.
  Show hours alone when the price is unknown.
- Apply current rates when reading usage. A rate change affects past months too.
- Check monthly limits before starting or waking a sandbox. Let work already
  in progress finish, even if it exceeds the budget or hours limit.
- Check requests one at a time per organization. At the running limit, discard
  prepared sandboxes first, then put the longest idle threads to sleep. If that
  won’t free enough space, refuse the request. Preparing a sandbox in advance
  never displaces another sandbox.
- Let agents read usage and limits over MCP. Keep changes to limits and rates
  out of the MCP server.

## Consequences

- Estimates exclude plan fees, credits, free allowances, taxes, traffic and disk
  charges during sleep. List prices need periodic review.
- Vercel and Upstash bill for CPU time used, which t3cloud can’t measure.
  Without custom rates their hours don’t count toward the budget. The monthly
  hours limit covers every provider.
- A build blocked by a limit appears as failed. Someone must start it again.
- The server coordinates starts in memory. Two servers sharing a database
  could both admit a sandbox for the last available slot.
