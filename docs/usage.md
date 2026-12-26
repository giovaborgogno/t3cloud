# Usage and limits

**Usage** shows how long your sandboxes ran in a month, by environment, provider and thread, and
an estimate of what that costs. Builds and sandboxes prepared ahead count too. Months are in UTC.

## Estimates

An estimate is the time a sandbox ran, times its size, times the provider's
[list price](reference/sandbox-providers.md#list-prices). It leaves out plan fees, credits, free
allowances, taxes, traffic and the disk of sleeping sandboxes. Your provider's bill is the one that
counts.

For a provider with no known price, Usage shows only hours. Set your own rate in **Usage → Rates**
to get an estimate, or when you pay something other than the list price.

## Limits

There are no limits until you set them in **Usage → Limits**:

- **Sandboxes running at once.** Builds count too. At the limit, t3cloud first removes a sandbox
  prepared ahead, then sleeps the thread that has been idle the longest.
- **Monthly budget in USD.** Compared with the estimate, so hours without a known price don't count.
- **Sandbox hours per month.** Counts every provider.

At a limit t3cloud refuses to start, wake or build. It never stops an agent that is working, so
the month can end above the limit. A build refused by a limit shows as failed. Start it again after
you change the limit.

From the command line:

```sh
bun run t3cloud usage get --month 2026-12
bun run t3cloud usage limits
bun run t3cloud usage set-limits --max-running 5 --monthly-budget-usd 50
bun run t3cloud usage set-limits --max-running null
```
