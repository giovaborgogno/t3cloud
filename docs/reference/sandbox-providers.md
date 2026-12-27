# Sandbox provider comparison

| Provider | ID | Largest sandbox | You choose | t3os | Can limit the internet | Sandbox URLs | Sleep keeps | Status | Variables |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [E2B](https://e2b.dev) | `e2b` | 8 vCPUs, 8 GB, 25 GB of disk | vCPUs, memory and disk | No | Yes, with wildcards | Private | Processes and files | Tested | `E2B_API_KEY` |
| [Daytona](https://www.daytona.io) | `daytona` | 4 vCPUs, 8 GB, 10 GB of disk | vCPUs, memory and disk | No | Exact names only | Private | Files | Tested | `DAYTONA_API_KEY` |
| [Freestyle](https://www.freestyle.sh) | `freestyle` | 32 vCPUs, 64 GB, 256 GB of disk | 6 sizes, disk of your choice | No | No | Public | Processes and files | Tested | `FREESTYLE_API_KEY` |
| [Upstash Box](https://upstash.com/box) | `upstash` | 8 vCPUs, 16 GB, 30 GB of disk | 3 sizes, each with its disk | No | Exact names only | Public | Files | Tested | `UPSTASH_BOX_API_KEY` |
| [Vercel Sandbox](https://vercel.com/sandbox) | `vercel` | 32 vCPUs, 64 GB, 64 GB of disk | 5 sizes, each with its disk | No | Yes, with wildcards | Public | Files | Tested | `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` |
| [Superserve](https://www.superserve.ai) | `superserve` | 16 vCPUs, 64 GB, 100 GB of disk | vCPUs, memory and disk | No | Yes, with wildcards | Private | Processes and files | Tested | `SUPERSERVE_API_KEY` |
| [Luxor](https://luxor.ai) | `tenki` | 16 vCPUs, 64 GB, 100 GB of disk | vCPUs, memory and disk | No | Yes, with wildcards | Public | Processes and files | Experimental | `TENKI_API_KEY` |
| [Agent37](https://www.agent37.com) | `agent37` | 8 vCPUs, 64 GB, 100 GB of disk | 6 sizes, disk of your choice | No | No | Private | Processes and files | Tested | `AGENT37_API_KEY` |
| [Styne](https://styne.ai) | `styne` | 16 vCPUs, 32 GB, 251 GB of disk | 4 sizes, each with its disk | No | No | Private | Processes and files | Experimental | `STYNE_API_KEY` |
| [Maritime](https://maritime.sh) | `maritime` | 16 vCPUs, 64 GB, 100 GB of disk | vCPUs, memory and disk | No | No | Private | Files | Experimental | `MARITIME_API_KEY` |
| [Instabox](https://instabox.sh) | `instabox` | 32 vCPUs, 64 GB, 200 GB of disk | 5 sizes, disk of your choice | Yes | No | Public | Processes and files | Tested | `INSTABOX_API_KEY` |
| [Buddy](https://buddy.works) | `buddy` | 12 vCPUs, 24 GB, 50 GB of disk | 4 sizes, each with its disk | No | No | Public | Files | Experimental | `BUDDY_TOKEN`, `BUDDY_WORKSPACE` |
| [Boat](https://boat.dev) | `boat` | 16 vCPUs, 32 GB, 251 GB of disk | 4 sizes, each with its disk | No | No | Private | Files | Experimental | `BOAT_API_KEY` |
| [Docker](https://www.docker.com) | `docker` | 32 vCPUs, 64 GB, 100 GB of disk | vCPUs, memory and disk | No | No | Private | Processes and files | Tested | None |

- **E2B**: More than 8 GB of memory needs E2B's Pro plan.
- **Daytona**: The key needs the sandboxes and snapshots permissions, and read:limits to show your real limits. Limiting the internet to some hosts needs Daytona's Tier 3 or higher.
- **Freestyle**: The free plan stops at 4 vCPUs, 8 GB of memory and 32 GB of disk, and Hobby at 8 vCPUs, 16 GB and 64 GB.
- **Vercel Sandbox**: Hobby stops at 4 vCPUs and 45 minutes per run, and Pro at 8 vCPUs and 24 hours. A longer run restarts from its disk.
- **Superserve**: The free plan stops at 2 vCPUs, 4 GB of memory and 8 GB of disk, and Developer at 4 vCPUs and 16 GB.
- **Luxor**: Luxor was called Tenki before. Luxor pauses a sandbox an hour after t3cloud stops looking after it, and deletes a paused one when your workspace's pause retention ends.
- **Agent37**: Before the first top-up, Agent37 runs up to 32 GB of memory at once across all your sandboxes.
- **Styne**: Starter and Pro stop at 8 vCPUs and 16 GB of memory.
- **Maritime**: The key needs the sandboxes scope. Maritime deletes a sandbox that runs for 24 hours. t3cloud moves that limit while the sandbox is in use, so keep t3cloud running.
- **Instabox**: Free only runs 4 vCPUs with 8 GB of memory and 20 GB of disk. Pro stops at 8 vCPUs, Builder at 16 and Team at 32. The key needs the images:read, images:write and images:delete scopes.
- **Buddy**: The token needs the Sandboxes scope.
- **Boat**: New Boat accounts need the $100 plan or higher, because the smaller one can't save snapshots. 16 vCPUs need the $250 plan, and cost $0.20 an hour instead of the $0.144 t3cloud estimates. The key needs the ci preset, and stops working after 30 days unless you give it a longer life. Boat keeps the disk of a sleeping thread for at least 14 days, and may delete it after that. What a setup script leaves in /tmp, /var/tmp, /var/cache or ~/.cache is not saved.
- **Docker**: Sandboxes run on the machine that runs t3cloud and share its disk.

## List prices

Hourly rates in USD per unit while a sandbox runs. [Usage](../usage.md) uses these rates unless you set your own. Unknown rates leave hours out of the cost estimate.

| Provider | vCPU | GB of memory | GB of disk | Last checked |
| --- | --- | --- | --- | --- |
| E2B | $0.0504 | $0.0162 | $0 | [2026-12-26](https://e2b.dev/pricing) |
| Daytona | $0.0504 | $0.0162 | $0.000108 | [2026-12-26](https://www.daytona.io/pricing) |
| Freestyle | $0.04032 | $0.0129 | $0.000086 | [2026-12-26](https://www.freestyle.sh/pricing) |
| Upstash Box | Unknown | Unknown | Unknown |  |
| Vercel Sandbox | Unknown | Unknown | Unknown |  |
| Superserve | $0.0504 | $0.0162 | $0 | [2026-12-26](https://www.superserve.ai/pricing) |
| Luxor | $0.0504 | $0.0162 | $0.000108 | [2026-12-26](https://luxor.ai/pricing) |
| Agent37 | $0.00275 | $0.0024 | $0.00011 | [2026-12-26](https://www.agent37.com/pricing) |
| Styne | $0.008 | $0 | $0 | [2026-12-26](https://styne.ai/pricing) |
| Maritime | $0.0055 | $0.00275 | $0 | [2026-12-26](https://maritime.sh/pricing) |
| Instabox | $0.004 | $0.00225 | $0.00011 | [2026-12-26](https://instabox.sh/pricing) |
| Buddy | $0.0144 | $0.0144 | $0.00011 | [2026-12-26](https://buddy.works/pricing) |
| Boat | $0.009 | $0 | $0 | [2026-12-26](https://docs.boat.dev/pricing.md) |
| Docker | Unknown | Unknown | Unknown |  |
