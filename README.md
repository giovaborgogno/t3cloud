# berth

Cloud environments for T3 Code. You define an environment once: a repository, a setup
script, variables, secrets and the hosts it may reach. Every chat you start in it gets its
own sandbox, started from a snapshot of that setup, so nothing is cloned or installed again.
A sandbox sleeps when you stop using it and wakes when you come back, with its disk intact.
The official T3 Code apps, desktop, web and phone, see all of it as one environment.

Unofficial. Not affiliated with or endorsed by T3 Tools, Inc.

> **For one person on their own machine only.** The hub runs a T3 Code server, and T3 calls
> that belong to no sandbox (a terminal opened without a project, for example) run on the
> hub's machine, where they can read the hub's secrets. Do not deploy it where other people
> can reach it. v2 fixes this; see [the v2 design](docs/design/README.md).

## How it works

You deploy one service, the hub, with a Postgres database. You pair T3 Code with it once,
like any other environment. Behind it:

- An environment appears in T3 Code as a project. Creating it starts a base sandbox, clones
  the repository, runs the setup script and takes a snapshot of the disk.
- Each new chat in that project starts its own sandbox from the snapshot. Chats do not share
  files or processes. Deleting a chat deletes its sandbox.
- A sandbox with no activity for five minutes is paused. A paused sandbox keeps its disk,
  costs nothing on E2B and stays in your chat list. Opening the chat or sending a message
  wakes it in about a second.
- Settings you change in the app, such as enabling a provider, are replayed to every
  sandbox, including sleeping ones when they next wake.

Sandboxes run on [E2B](https://e2b.dev), which runs each one as a Firecracker micro-VM.

The hub does not implement T3's protocol by hand. It loads T3's own contracts and socket
framing from a pinned commit (`T3_PIN`), and routes each of the 279 RPC methods to the
sandbox that owns the chat, project or path it names.

## What it stores

Everything lives in Postgres: environments, secrets, sandbox records, the settings you
changed in the app, and the hub's own T3 state (pairings, sessions and its signing keys).
The hub's disk is disposable; a redeploy restores it from the database.

Secret values, sandbox tokens and the T3 state are encrypted with envelope encryption:
each value gets its own random key, AES-256-GCM, and that key is wrapped with a master key
derived from `BERTH_MASTER_KEY`. Keep the master key somewhere safe. Without it the stored
secrets cannot be read, and a hub started with a different key refuses to use them.

## Deploy

You need:

- An [E2B](https://e2b.dev) API key. Sandboxes run on your E2B account and you pay E2B for
  them. E2B's free tier allows ten sandboxes running at once and one hour of continuous
  runtime per sandbox.
- A host that runs a Docker image as a long-lived service with at least 1 GB of memory, and
  a Postgres database. The hub keeps WebSockets open and runs T3's server as a child
  process, so serverless platforms such as Vercel do not fit.

### Render

`render.yaml` describes the service and its database. In Render, create a Blueprint from
your copy of this repository and fill in `E2B_API_KEY` when asked. Render generates
`BERTH_MASTER_KEY` and `BERTH_ADMIN_TOKEN`; copy the admin token from the service's
Environment tab to sign in to the settings page. The service uses the `1c-2g` plan (1 CPU,
2 GB); the default `0.5c-512mb` does not have enough memory. The blueprint has not been
deployed yet; the same image has been run locally against Postgres and E2B.

### Anywhere else

```bash
docker build -t berth .
```

```bash
docker run -d -p 43918:43918 -e DATABASE_URL=postgres://... -e BERTH_MASTER_KEY=... -e E2B_API_KEY=... -e BERTH_ADMIN_TOKEN=... -e BERTH_PUBLIC_URL=https://berth.example.com berth
```

Make a master key or an admin token with `openssl rand -base64 32`, or with
`bun run berth keygen` from a checkout. Put TLS in front of the port; the hub itself speaks
plain HTTP.

On the first start the hub builds its E2B template, which holds Node, git, `t3`, Claude
Code, Codex and OpenCode. Later starts reuse it.

## Use it

1. Open `/berth` on your hub, for example `https://berth.onrender.com/berth`, and sign in
   with the admin token.
2. Add credentials. They are given to every environment. Presets fill in the details for a
   Claude subscription token (from `claude setup-token`), an Anthropic API key, an OpenAI
   API key and a GitHub token.
3. Create an environment: a name, an optional repository, a setup script, variables (one
   `NAME=value` per line), secrets for this environment only, and the allowed hosts. Wait
   for its status to read ready.
4. Create a pairing link and open it in a browser, or add it as an environment in the T3 Code
   app. Do this once per device.
5. In T3 Code, start a chat in the environment's project.

### Secrets

Each secret has one of two modes:

- **Inside the sandbox.** The value is an environment variable in the sandbox, visible to
  every process, like a variable in a local `.env`.
- **Injected on the way out.** The sandbox only sees a placeholder. E2B's network proxy
  writes the real value into a header of requests to the hosts you list, so the agent and
  anything it runs never see it. The header's value is a template: `{value}` is the secret,
  and `{basic}` is `x-access-token:<value>` in base64, for git over HTTPS.

The GitHub preset injects the token on `github.com` for git and on `api.github.com` for the
API, meant to let private repositories clone and push without the token ever being in the
sandbox.

An environment's secret overrides a credential with the same name.

### Network

Leave allowed hosts empty for full internet access. With a list, a sandbox reaches only
those hosts and the hosts its injected secrets name. Package registries are not added for
you: list `registry.npmjs.org` and the like if the setup script or the agent needs them.

### Editing an environment

Changing the repository or the setup script rebuilds the snapshot. Rebuild also refreshes it
by hand, for example after the repository moved on. Chats already running keep the sandbox
they started with.

## Run it locally

You need [Bun](https://bun.sh) 1.4 or newer, Node 24 or newer, git and a Postgres database.

```bash
git clone https://github.com/giovaborgogno/berth && cd berth
```

```bash
bun run setup
```

Make the master key once and keep it with the other settings in `.env`, which Bun reads on
each start. A different key on a later start cannot read the secrets saved with the first one.

```bash
echo "BERTH_MASTER_KEY=$(bun run berth keygen)" > .env
```

Then add `DATABASE_URL` and `E2B_API_KEY` to `.env`.

```bash
bun run berth up
```

The hub prints its admin token on the first start and its settings page address. It listens
on `127.0.0.1:43918`. To reach it from a phone, put the machine on a private network you
trust, such as Tailscale, and start it with `BERTH_HOST=0.0.0.0` and
`BERTH_PUBLIC_URL=http://your-machine:43918`.

`bun run berth pair` prints a pairing link and `bun run berth list` lists sandboxes. Set
`BERTH_URL` and `BERTH_ADMIN_TOKEN` to run them against a deployed hub.

## Settings

| Variable               | Default                  | Meaning                                    |
| ---------------------- | ------------------------ | ------------------------------------------ |
| `DATABASE_URL`         | required                 | Postgres connection string                 |
| `BERTH_MASTER_KEY`     | required                 | At least 32 characters; encrypts secrets   |
| `E2B_API_KEY`          | required                 | E2B account the sandboxes run on           |
| `BERTH_ADMIN_TOKEN`    | generated and stored     | Token for the settings page and the CLI    |
| `BERTH_PUBLIC_URL`     | `RENDER_EXTERNAL_URL`    | Address printed for the settings page      |
| `PORT` or `BERTH_PORT` | `43918`                  | Port the hub listens on                    |
| `BERTH_HOST`           | `127.0.0.1`, image: all  | Interface the hub listens on               |
| `BERTH_IDLE_MS`        | `300000`                 | Idle time before a sandbox is paused       |
| `BERTH_DIR`            | `~/.berth`, image: /data | Local working files, rebuilt on each start |
| `BERTH_E2B_TEMPLATE`   | `berth-t3-<t3 version>`  | E2B template name                          |

## Security

- T3 Code clients authenticate against the hub's own T3 server, with the same pairing and
  sessions as any T3 environment. The hub refuses a socket that server would refuse.
- Every paired client has full access to every environment. There are no per-user
  permissions.
- The settings page and its API need the admin token.
- The hub's own T3 server, and anything an agent runs there, does not get the master key,
  the database URL, the E2B key or the admin token in its environment.
- Sandbox servers are reachable at a public E2B address and protected by a T3 session token
  that only the hub holds.
- If the hub stops, E2B pauses each running sandbox within ten minutes.

## Known limits

- Tested end to end with OpenCode's free models: secrets in both modes, the allowlist,
  editing, rebuilding and deleting environments, and restarts. Not yet tried with real
  tokens: Claude Code with a subscription token injected on the way out, Codex with an
  OpenAI key, and cloning a private repository with the GitHub preset. If the Claude token
  fails on the way out, store it inside the sandbox instead.
- Provider status and the model list in the app come from the hub's own T3 server, which is
  why the image installs the agent CLIs. When the hub itself is not signed in to Claude or
  Codex, it gives its own T3 server a placeholder token so their models show up; the real
  token is used only inside sandboxes, so in an environment without a Claude credential,
  Claude has nothing to sign in with. The app's own sign-in buttons, such as signing in to
  Codex with ChatGPT, only reach the hub.
- A chat started without a project runs on the hub itself, not in a sandbox, and only with
  the placeholder tokens above.
- Deleting a chat asks whether to delete its worktree too. Either answer is fine; the
  sandbox is deleted either way.
- T3 Code changes fast. A client much newer than `T3_PIN` may call methods the hub does not
  know. `bun run routing:check` reports what changed after you move the pin.

## Layout

- `src/cli.ts`: the `berth` command.
- `src/hub.ts`: the RPC hub. `src/front.ts`: the public listener, authentication and the
  settings page (`src/page.html`).
- `src/home.ts`: the hub's own T3 server. `src/homeState.ts`: saving and restoring its state.
- `src/sandboxes.ts`: environments, chat sandboxes, sleep and wake.
- `src/store.ts`, `src/db/schema.ts`, `drizzle/`: Postgres storage and migrations.
  `src/vault.ts`: encryption.
- `src/drivers/`: the driver contract and the E2B driver.
- `src/wake.ts`: the subscriptions that wake a sleeping sandbox.
- `routing/methods.json`: how each T3 method is routed, generated by `scripts/routing.ts`.
- `scripts/build.ts`: bundles the hub for the Docker image.
- `dev/rpc.ts`: calls one RPC method on a running hub, for debugging.
