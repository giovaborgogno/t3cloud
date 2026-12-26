# 21. Show what sandboxes cost, and limit it

Accepted.

## Context

Every thread, build and prepared sandbox costs money at a provider, and t3cloud showed neither how
long they ran nor what that came to. Providers have no common billing API, and t3cloud only has
keys that start sandboxes. A limit also has to hold when several threads start at once.

## Decision

t3cloud records when each sandbox runs, in Postgres, with its size and provider. The record
stays when the thread or the environment is deleted.

- **After a crash, time counts only up to when the sandbox was last seen running.** t3cloud
  confirms running sandboxes every minute or two. If one turns out to have stopped while the server
  was down, its time ends at the last confirmation. If it is still running, the time in between
  counts.
- **Money is always an estimate.** It is hours times size times the provider's list price, or the
  organization's own rate. Prices are in the code only with the provider's page and the date
  somebody read it. A provider without one shows hours and no amount.
- **Prices apply when somebody looks.** A new rate changes past months too.
- **Limits refuse new work only.** Starting, waking, preparing and building stop. An agent that is
  working goes on, also past the limit.
- **One place admits every sandbox**, one at a time per organization. At the limit of running
  sandboxes it first removes a prepared one, then sleeps the thread idle the longest, and
  refuses only when that is not enough. A sandbox prepared ahead never makes room for itself.
- **Agents can read usage but not change limits.** The MCP server doesn't offer that operation.

## Consequences

- An estimate leaves out plan fees, credits, free allowances, taxes, traffic and the disk of
  sleeping sandboxes. The provider's bill is the one that counts.
- Vercel and Upstash charge for the CPU time used, which t3cloud can't see, so they have no price.
  A budget doesn't stop them until the organization sets a rate. A limit in hours always works.
- A build refused by a limit shows as failed, with the reason, and someone starts it again.
- Turns are taken in the server's memory, like the rest of the fleet, so two servers on one
  database would each admit up to the limit.
- List prices get old. Somebody has to read the pages again and change the date.
