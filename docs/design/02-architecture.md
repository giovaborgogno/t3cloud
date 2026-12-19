# Architecture

## Two planes

berth has two surfaces with different callers, protocols and auth. Keep them apart in code.

| Plane         | Who calls it                                 | Protocol                                         | Auth                                        |
| ------------- | -------------------------------------------- | ------------------------------------------------ | ------------------------------------------- |
| Control plane | Web UI, CLI, REST clients, MCP clients       | berth's contract over HTTP (REST + OpenAPI), MCP | Better Auth session, API key or OAuth token |
| T3 gateway    | T3 Code apps (desktop, mobile, app.t3.codes) | T3's own protocol: HTTP routes and WebSocket RPC | T3 bearer sessions that berth issues        |

The control plane is where people and agents manage berth. The gateway is where T3 Code
works. Both call the same core use cases; neither calls the other.

## Components

```
 browser ───────── HTTPS ──┐      ┌─ berth server (one image) ────────────────────────┐
 CLI, berth mcp ── HTTPS ──┼────► │ web UI (static)                                    │
                           │      │ /berth/v1    control-plane API (REST, OpenAPI)     │
                           │      │ /berth/auth  Better Auth                           │
 T3 Code ── HTTPS + WSS ───┴────► │ T3 gateway, same host                              │
                                  │ workers: builds, sleep sweeper, cleanup            │
                                  │            all of the above call core use cases    │
                                  └──────┬───────────────────┬─────────────────┬───────┘
                                         │                   │                 │ wss + bearer
                                         ▼                   ▼                 ▼
                                    Postgres        sandbox provider API   thread sandboxes
                                                    (E2B, org's key)       t3 serve :3773,
                                                                           agent, /workspace
```

- **Web UI**: a static single-page app served by the server. It calls `/berth/v1` and
  `/berth/auth` like any other client.
- **Control-plane API**: the contract (see [Stack](06-stack.md#the-contract)) served as REST
  with an OpenAPI document.
- **MCP server**: `berth mcp`, inside the CLI, over stdio. One tool per operation, each one
  SDK call made with the CLI's login or API key, so it adds no logic and no permissions of
  its own. A hosted `/mcp` with OAuth comes later, when a remote client needs it; being
  inside the server, it will call the core use cases like the REST handlers.
- **Better Auth**: sign-in, organizations, members, invitations, API keys, device codes for
  the CLI, and the OAuth authorization server for MCP clients.
- **T3 gateway**: answers T3 Code on berth's one host. Some calls it answers from
  Postgres; calls that belong to a thread go to that thread's sandbox; the rest are refused.
  See [T3 gateway](03-t3-gateway.md).
- **Core**: use cases (create environment, start build, connect, start thread, wake, sleep,
  delete). Pure logic against ports: database, vault, sandbox provider, clock, events.
- **Workers**: build runner, idle sweeper, cleanup of orphaned sandboxes and snapshots. They
  run in the same process at first and can be split out later.
- **Sandbox provider**: an interface with E2B as the first driver. The interface is what the
  v1 driver already has: create from template or snapshot, snapshot, pause, resume, kill,
  run a command, endpoint, network rules.

## Connections

All connections start at the T3 app or at the server. Sandboxes never call the server.

1. **T3 Code → gateway.** HTTPS for auth, the descriptor and uploads; a WebSocket for RPC.
   The bearer session tells the gateway which person and organization; the project or
   thread in each call tells it which environment.
2. **Server → sandbox.** The server holds one WebSocket to the T3 server inside every awake
   sandbox (`wss://3773-<sandbox>.e2b.app/ws`), whether or not a T3 app is connected. It
   authenticates with a bearer token minted inside the sandbox and E2B's traffic access
   token. Through it the server watches the thread's shell: a running turn keeps the
   sandbox awake, and the thread index stays current while the person's laptop is closed
   (v1's sweeper works this way). T3 apps share that connection. After a reconnect or a
   server restart, the server reads the full shell again.
3. **Server → sandbox provider.** The provider's API, with the organization's key: create,
   pause, resume, kill, run commands, snapshot, set network rules.
4. **Sandbox → internet.** Through the provider's egress, which enforces the environment's
   allowlist outside the sandbox.

Consequences:

- The server must be reachable by T3 Code, but sandboxes need no inbound route to it.
- A server restart drops T3 connections; clients reconnect. Sandboxes keep running and
  sleep on their own (see below).
- v2 runs one server instance. More would need wake coordination and shell fan-out between
  instances; nothing needs that yet.

## Sandbox lifecycle

```
           build (setup script)            first message
 template ───────────────────────► snapshot ────────────────► thread sandbox ⇄ asleep ──► deleted
           build sandbox is deleted                            wake / sleep        thread deleted
           after the snapshot
```

- **Build**: a sandbox from the berth template; clone repositories, run the setup script,
  capture what the gateway needs to answer without a sandbox (provider list, models,
  repository facts, see [T3 gateway](03-t3-gateway.md#manifest)), take a snapshot, delete
  the sandbox. No sandbox stays alive per environment. (In v1 a base sandbox stayed alive and
  served the project screen; v2 removes it.)
- **Thread sandbox**: created from the snapshot on a thread's first message. Secrets are written
  at start, never baked into the snapshot.
- **Sleep**: after the idle time with no calls that wake and no agent turn running.
- **Safety net**: sandboxes are created with the provider's own timeout set to pause, and the
  server keeps extending it while they are in use. If the server dies, the provider pauses
  them anyway.
- **Delete**: when the thread is deleted in T3, when the environment is deleted, or from the
  environment's page. berth never deletes a sandbox on its own: the sandbox holds the
  thread's history, and losing it loses the thread.
- **Ingress**: sandboxes are created with E2B's `allowPublicTraffic: false` (a traffic access
  token is required) and `exposeLocalhostPorts: false`, so neither T3's port nor a dev
  server the agent starts is open to the internet. Both options are in the E2B SDK berth
  pins (`e2b/dist/index.d.ts`); phase 0 tests them live.

## Deployment

- One Docker image runs every part. Environment variables pick the domain, the database and
  the master key.
- The gateway holds long-lived WebSockets, so the server runs as a long-lived process, not as
  serverless functions.
- One host serves everything: the UI, the API and T3 Code. No wildcard DNS or certificate;
  locally it is `localhost:<port>`. Any host that runs a long-lived container works (Render,
  Fly, a VPS).
- Paths are split so they never collide. Every path T3's contracts use (`/api`, `/oauth`,
  `/.well-known`, `/health`, `/v1`, `/v2`) belongs to the gateway, even when the gateway
  denies it. berth's own API and auth live under `/berth`, and the UI owns every other
  path. A test checks the split against the generated inventory.
- Postgres is the only stateful dependency. Nothing on the server's disk needs to survive a
  restart.
- The server refuses to start without a master key.
- Sign-up is closed by default. If an email allowlist is configured it applies to every
  registration, including the first. With an empty list only the first registration is allowed.
