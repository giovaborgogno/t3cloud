# berth

Cloud environments for T3 Code. Each project runs in its own cloud sandbox that sleeps when
you stop using it and wakes when you come back, with its disk and chats intact. The official
T3 Code apps see all of it as one environment.

Unofficial. Not affiliated with or endorsed by T3 Tools, Inc.

## How it works

You run one process, the hub, on a machine you control. You pair T3 Code with it once, like
any other environment. Behind it:

- Every project is a sandbox running the official `t3 serve`. The hub routes each chat,
  project and file call to the sandbox that owns it and merges their chat lists.
- A sandbox with no activity for five minutes is paused. It is not paused while a turn is
  running. A paused sandbox keeps its disk and stays in your chat list.
- Opening a project or sending a message wakes its sandbox. On E2B that takes about a second.
- Creating a project in T3 Code creates a sandbox. Deleting the project deletes it.

The hub does not implement T3's protocol by hand. It loads T3's own contracts and socket
framing from a pinned commit (`T3_PIN`), so it serves all 279 RPC methods.

## Requirements

- [Bun](https://bun.sh) 1.4 or newer, Node 24 or newer, and git.
- An [E2B](https://e2b.dev) account and API key. Sandboxes run on your account and you pay
  E2B for them.
- T3 Code 0.1.16 on the devices you pair.

## Set up

```bash
git clone https://github.com/giovaborgogno/berth && cd berth
```

```bash
bun run setup
```

```bash
export E2B_API_KEY=...
```

Build the sandbox template once per E2B account. It holds Node, git, `t3`, Claude Code and
Codex.

```bash
bun run berth template
```

## Run

Give the sandboxes the credentials your agents need, then start the hub. The hub copies
these variables into every sandbox when they are set: `ANTHROPIC_API_KEY`,
`CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`), `OPENAI_API_KEY` and `GITHUB_TOKEN`
(used to clone and push private repositories). Change the list with `BERTH_SANDBOX_ENV`.

```bash
export CLAUDE_CODE_OAUTH_TOKEN=...
```

```bash
bun run berth up
```

The sandbox template ships Claude Code, Codex and OpenCode. OpenCode's free models need no
key, which makes them the quickest way to see a turn run: add an OpenCode provider in the
app's settings and pick one. Settings you change in the app are replayed to every sandbox,
including sleeping ones when they next wake. After changing what the template installs,
rebuild it with `bun run berth template`.

`berth up` prints a pairing link. Open it in a browser, or add it as an environment in the T3 Code
app. Print a new link any time:

```bash
bun run berth pair
```

Create an environment: a repository, a setup script, variables, secrets and network rules.
It shows up in T3 Code as a project, and every new chat in it gets its own sandbox,
isolated from the other chats.

```bash
bun run berth create my-app --repo https://github.com/you/my-app.git --setup ./setup.sh --env NODE_ENV=development --secret STRIPE_KEY@api.stripe.com
```

- `--setup` runs once. berth then takes a snapshot, and every chat starts from it instead
  of cloning and installing again.
- `--env NAME=value` is a plain variable, stored in `BERTH_DIR` and visible inside the sandbox.
- `--secret NAME@host` reads `NAME` from your shell and stores it in E2B's secret store, not
  in berth. Inside the sandbox `NAME` holds only a placeholder; E2B swaps in the real value
  on requests to `host` that send it as `Authorization: Bearer $NAME`. Use
  `NAME@host:Header` for an API that reads the key from another header.
- `--allow host` limits outbound traffic to the listed hosts. It does not work yet: a
  sandbox with an allowlist fails to start.

A project created from T3 Code itself becomes an environment with no repository or setup.

```bash
bun run berth list
```

`berth sleep <id>`, `berth wake <id>` and `berth delete <id>` act on one sandbox.

## Reach it from your phone

The hub listens on `127.0.0.1:43918`. To pair a phone or another computer, put it on a
private network you trust, such as Tailscale, and set:

```bash
BERTH_HOST=0.0.0.0 BERTH_PUBLIC_URL=http://your-machine:43918 bun run berth up
```

Do not expose the port to the open internet without TLS in front of it.

## Settings

| Variable                   | Default                                        | Meaning                              |
| -------------------------- | ---------------------------------------------- | ------------------------------------ |
| `BERTH_DRIVER`             | `e2b` when `E2B_API_KEY` is set, else `docker` | Where sandboxes run                  |
| `BERTH_IDLE_MS`            | `300000`                                       | Idle time before a sandbox is paused |
| `BERTH_PORT`, `BERTH_HOST` | `43918`, `127.0.0.1`                           | Where the hub listens                |
| `BERTH_DIR`                | `~/.berth`                                     | Hub state, including sandbox tokens  |
| `BERTH_E2B_TEMPLATE`       | `berth-sandbox`                                | E2B template name                    |
| `BERTH_SANDBOX_ENV`        | see above                                      | Variables copied into sandboxes      |

The Docker driver runs sandboxes as local containers, for trying berth without an account:
`docker build --tag berth-sandbox:dev images/sandbox`.

## Security

- T3 Code clients authenticate against the hub's own T3 server, with the same pairing and
  sessions as any T3 environment. The hub refuses a socket that server would refuse.
- Every paired client has full access to every sandbox. There are no per-user permissions.
- Sandbox servers are reachable at a public E2B address and protected by a T3 session token
  that only the hub holds.
- If the hub stops, E2B pauses each running sandbox within ten minutes.

## Known limits

- Provider status and the model list shown in the app come from the hub's machine, not from
  the sandboxes, so install the agent CLIs you want to pick there too. Agents inside a
  sandbox sign in with the variables above; the app's own sign-in buttons only reach the hub.
- T3 Code changes fast. A client much newer than `T3_PIN` may call methods the hub does not
  know. `bun run routing:check` reports what changed after you move the pin.
- A client that reconnects gets a fresh chat list instead of resuming from where it was.
- An environment cannot be changed after creating it, and the snapshot is not refreshed
  when the repository moves on.
- Per-chat sandboxes, snapshots and secrets are implemented in the E2B driver only.

## Layout

- `src/cli.ts`: the `berth` command.
- `src/hub.ts`: the RPC hub. `src/front.ts`: the public listener and authentication.
- `src/home.ts`: the hub's own T3 server. `src/sandboxes.ts`: sandbox state, sleep and wake.
- `src/drivers/`: the driver contract, and the E2B and Docker drivers.
- `src/wake.ts`: the subscriptions that wake a sleeping sandbox.
- `routing/methods.json`: how each T3 method is routed, generated by `scripts/routing.ts`.
- `dev/lifecycle.ts`: checks the whole lifecycle against a running hub.
