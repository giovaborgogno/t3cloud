# Sandbox provider comparison

| Provider | ID | Largest sandbox | Can limit the internet | Sandbox URLs | Sleep keeps | Status | Variables |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [E2B](https://e2b.dev) | `e2b` | 8 vCPUs, 8 GB | Yes, with wildcards | Private | Processes and files | Tested | `E2B_API_KEY` |
| [Daytona](https://www.daytona.io) | `daytona` | 4 vCPUs, 8 GB | Exact names only | Private | Files | Tested | `DAYTONA_API_KEY` |
| [Freestyle](https://www.freestyle.sh) | `freestyle` | 32 vCPUs, 64 GB, 5 fixed sizes | No | Public | Processes and files | Tested | `FREESTYLE_API_KEY` |
| [Upstash Box](https://upstash.com/box) | `upstash` | 8 vCPUs, 16 GB, 3 fixed sizes | Exact names only | Public | Files | Tested | `UPSTASH_BOX_API_KEY` |
| [Vercel Sandbox](https://vercel.com/sandbox) | `vercel` | 32 vCPUs, 64 GB, 5 fixed sizes | Yes, with wildcards | Public | Files | Experimental | `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` |
| [Superserve](https://www.superserve.ai) | `superserve` | 16 vCPUs, 64 GB | Yes, with wildcards | Private | Processes and files | Tested | `SUPERSERVE_API_KEY` |
| [Luxor](https://luxor.ai) | `tenki` | 16 vCPUs, 64 GB | Yes, with wildcards | Public | Processes and files | Experimental | `TENKI_API_KEY` |
| [boxd](https://boxd.sh) | `boxd` | 8 vCPUs, 32 GB, 4 fixed sizes | Yes, with wildcards | Public | Processes and files | Experimental | `BOXD_API_KEY` |
| [Agent37](https://www.agent37.com) | `agent37` | 4 vCPUs, 32 GB, 4 fixed sizes | No | Private | Processes and files | Experimental | `AGENT37_API_KEY` |
| [Styne](https://styne.ai) | `styne` | 16 vCPUs, 32 GB, 4 fixed sizes | No | Private | Processes and files | Experimental | `STYNE_API_KEY` |
| [Maritime](https://maritime.sh) | `maritime` | 16 vCPUs, 64 GB | No | Private | Files | Experimental | `MARITIME_API_KEY` |
| [Instabox](https://instabox.sh) | `instabox` | 32 vCPUs, 64 GB, 5 fixed sizes | No | Public | Processes and files | Experimental | `INSTABOX_API_KEY` |
| [Buddy](https://buddy.works) | `buddy` | 12 vCPUs, 24 GB, 4 fixed sizes | No | Public | Files | Experimental | `BUDDY_TOKEN`, `BUDDY_WORKSPACE` |
| [Docker](https://www.docker.com) | `docker` | 32 vCPUs, 64 GB | No | Private | Processes and files | Tested | None |

- **E2B**: More than 8 GB of memory needs E2B's Pro plan.
- **Daytona**: The key needs the sandboxes and snapshots permissions, and read:limits to show your real limits. Limiting the internet to some hosts needs Daytona's Tier 3 or higher.
- **Freestyle**: The free plan stops at 4 vCPUs and 8 GB of memory, and Hobby at 8 vCPUs and 16 GB.
- **Vercel Sandbox**: Hobby stops at 4 vCPUs and 45 minutes per run, and Pro at 8 vCPUs and 24 hours. A longer run restarts from its disk.
- **Superserve**: The free plan stops at 2 vCPUs, 4 GB of memory and 8 GB of disk, and Developer at 4 vCPUs and 16 GB.
- **Luxor**: Luxor was called Tenki before. Luxor pauses a sandbox an hour after t3cloud stops looking after it, and deletes a paused one when your workspace's pause retention ends.
- **Styne**: Starter and Pro stop at 8 vCPUs and 16 GB of memory.
- **Maritime**: The key needs the sandboxes scope. Maritime deletes a sandbox that runs for 24 hours. t3cloud moves that limit while the sandbox is in use, so keep t3cloud running.
- **Instabox**: Free stops at 4 vCPUs, Pro at 8, Builder at 16 and Team at 32. The key needs the images:write and images:delete scopes.
- **Buddy**: The token needs the Sandboxes scope.
- **Docker**: Sandboxes run on the machine that runs t3cloud and share its disk.
