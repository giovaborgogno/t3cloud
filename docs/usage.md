# Usage and limits

Open **Usage** to see sandbox hours and estimated costs for a calendar month
in UTC. The totals include builds and sandboxes [prepared while you type](environments.md#how-a-thread-starts).
Deleting a thread or environment leaves its usage in the totals.

Compare environments and providers, or see up to 20 of your threads ranked by
estimated cost. **Running now** always shows the current count, even when you
choose a past month.

## Estimates

t3cloud multiplies running time by the hourly rates for the sandbox’s vCPUs,
memory and disk. It uses [list prices](reference/sandbox-providers.md#list-prices)
unless you set your own rates in **Usage → Rates**. Rates apply to past months
too. A blank rate field counts as zero when you save.

A provider without a rate contributes hours but no cost. Set a custom rate
to include that provider in the estimate. Estimates exclude plan fees, credits,
free allowances, taxes, network traffic and disk charges during sleep. Check
your provider’s bill for actual charges.

## Limits

Open **Usage → Limits** to set any of these limits. Leave a field blank to
remove its limit. By default, all three are blank.

- **Maximum running sandboxes** includes builds. To make room for a new
  sandbox, t3cloud first discards a prepared sandbox, then puts the thread
  that’s been idle longest to sleep. If too few are idle, the request fails.
- **Monthly budget (USD)** uses the estimated cost. Hours without a rate
  don’t count.
- **Sandbox hours per month** counts time across all providers.

At a monthly limit, t3cloud won’t start or wake sandboxes, including for
builds. Running agents keep working, so you can exceed the limit. A blocked
build appears as failed. Start it again once there’s room or the limit resets.

## From the CLI

Check a month, see the current limits, then set a five-sandbox limit and a
$50 monthly budget. The last command removes only the running limit.

```sh
t3cloud usage get --month 2026-12
t3cloud usage limits
t3cloud usage set-limits --max-running 5 --monthly-budget-usd 50
t3cloud usage set-limits --max-running null
```
