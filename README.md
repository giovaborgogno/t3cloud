# berth

Cloud environments for T3 Code. One hub pairs with the official T3 Code apps as a single
environment and routes each project and chat to the T3 server that owns it.

Unofficial. Not affiliated with or endorsed by T3 Tools, Inc.

## Status

Spike. What works today, against the official T3 Code 0.1.16 server and web interface:

- The hub serves all 279 T3 RPC methods without implementing any of them by hand. It loads
  T3's own contracts and socket framing from a pinned commit (`T3_PIN`).
- Several T3 servers sit behind one hub. The chat list is merged, and calls are routed by
  chat, project or workspace path.
- `routing/methods.json` is generated from the contracts. `bun run routing:check` fails when
  T3 adds, removes or re-keys a method.

Not built yet: sandbox lifecycle (create, sleep, wake, delete), provider drivers, the hub's
own authentication and pairing, resume cursors for the merged chat list, and a policy for
the 131 methods that carry no routing key.

## Layout

- `src/hub.ts`: the hub.
- `scripts/setup.sh`: fetches T3 Code at `T3_PIN` into `vendor/` and installs what the hub imports.
- `scripts/routing.ts`: generates and checks the routing table.
- `dev/`: a test client, a development HTTP front and a browser check.

## Run

```bash
bun run setup
```

```bash
BERTH_UPSTREAMS='[{"id":"vm-a","url":"ws://127.0.0.1:43921","token":"..."}]' bun run hub
```

Issue each upstream token on its server with `t3 auth session issue --token-only`.
