# berth

Cloud environments for T3 Code. One hub pairs with the official T3 Code apps as a single
environment and routes each project and chat to the T3 server that owns it.

Unofficial. Not affiliated with or endorsed by T3 Tools, Inc.

## Status

Spike. What works today, against the official T3 Code 0.1.16 server and web interface:

- The hub serves all 279 T3 RPC methods without implementing any of them by hand. It loads
  T3's own contracts and socket framing from a pinned commit (`T3_PIN`).
- Each sandbox runs its own official `t3 serve`. The hub merges their chat lists and routes
  calls by chat, project or workspace path. Every sandbox has a unique workspace root,
  `/berth/<id>/workspace`, so a path names one sandbox.
- Sandbox lifecycle with the local Docker driver: create, sleep when idle, wake on intent,
  delete. A sleeping sandbox keeps its disk and stays in the chat list, also across a hub
  restart. Only the methods in `src/wake.ts` wake a sandbox; any other call to a sleeping
  sandbox waits until something wakes it. A sandbox with a running turn is not put to sleep.
- A "home" T3 server that never sleeps answers the 131 methods that carry no routing key.
- `routing/methods.json` is generated from the contracts. `bun run routing:check` fails when
  T3 adds, removes or re-keys a method.

Not built yet: drivers for hosted providers, the hub's own authentication and pairing (the
admin endpoint and the socket trust whoever reaches the loopback port), resume cursors for
the merged chat list, reading a sleeping chat's history without waking it, settings and
provider sign-in shared across sandboxes, and snapshots built from a blueprint.

## Layout

- `src/hub.ts`: the hub, and its admin endpoint `POST /berth/admin`.
- `src/sandboxes.ts`: sandbox state, the merged chat list, sleep and wake.
- `src/drivers/`: the driver contract and the Docker driver.
- `src/wake.ts`: the methods that wake a sleeping sandbox.
- `images/sandbox/`: the sandbox image, an official `t3` release on Node.
- `scripts/setup.sh`: fetches T3 Code at `T3_PIN` into `vendor/` and installs what the hub imports.
- `scripts/routing.ts`: generates and checks the routing table.
- `dev/`: test clients, a lifecycle check, a development HTTP front and a browser check.

## Run

```bash
bun run setup
```

```bash
docker build --tag berth-sandbox:dev images/sandbox
```

Start a home T3 server and issue a token for it with `t3 auth session issue --token-only`.

```bash
BERTH_HOME_HTTP=http://127.0.0.1:43921 BERTH_HOME_TOKEN=... bun run hub
```

```bash
curl -X POST 127.0.0.1:43918/berth/admin -d '{"op":"create","name":"my-project"}'
```

The other operations are `list`, `sleep`, `wake` and `delete`, the last three with an `id`.
`BERTH_IDLE_MS` sets how long a sandbox stays up without activity (default 300000).
`bun run dev/lifecycle.ts` checks the whole cycle against a running hub.
