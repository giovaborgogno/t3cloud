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
 browser ───────── HTTPS ──┐
 CLI, scripts ──── HTTPS ──┤      ┌─ berth server (one image) ────────────────────────┐
 MCP clients ───── HTTPS ──┼────► │ web UI (static)                                    │
                           │      │ /api/v1    control-plane API (REST, OpenAPI)       │
                           │      │ /mcp       MCP server                              │
                           │      │ /api/auth  Better Auth                             │
 T3 Code ── HTTPS + WSS ───┴────► │ <env>.berth.example  T3 gateway                    │
                                  │ workers: builds, sleep sweeper, cleanup            │
                                  │   /mcp calls /api/v1; the rest call core use cases │
                                  └──────┬───────────────────┬─────────────────┬───────┘
                                         │                   │                 │ wss + bearer
                                         ▼                   ▼                 ▼
                                    Postgres        sandbox provider API   thread sandboxes
                                                    (E2B, org's key)       t3 serve :3773,
                                                                           agent, /workspace
```

- **Web UI**: a static single-page app served by the server. It calls `/api/v1` and
  `/api/auth` like any other client.
- **Control-plane API**: the contract (see [Stack](06-stack.md#the-contract)) served as REST
  with an OpenAPI document.
- **MCP server**: one tool per operation, over streamable HTTP, authorized with OAuth 2.1.
  Like the CLI, it is a client of the control-plane API: each tool is one SDK call made with
  the caller's token, so it adds no logic and no permissions of its own.
- **Better Auth**: sign-in, organizations, members, invitations, API keys, device codes for
  the CLI, and the OAuth authorization server for MCP clients.
- **T3 gateway**: answers T3 Code on each environment's hostname. Some calls it answers from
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
   The hostname tells the gateway which environment; the bearer session tells it which
   member.
2. **Gateway → sandbox.** For a thread's calls, the gateway opens a WebSocket to the T3 server
   inside that thread's sandbox (`wss://3773-<sandbox>.e2b.app/ws`) with a bearer token minted
   inside the sandbox. One upstream connection per awake sandbox, shared by that member's
   clients.
3. **Server → sandbox provider.** The provider's API, with the organization's key: create,
   pause, resume, kill, run commands, snapshot, set network rules.
4. **Sandbox → internet.** Through the provider's egress. The allowlist and the injection of
   outbound secrets happen there, outside the sandbox.

Consequences:

- The server must be reachable by T3 Code, but sandboxes need no inbound route to it.
- A server restart drops T3 connections; clients reconnect. Sandboxes keep running and
  sleep on their own (see below).
- With more than one server instance, any instance can serve any environment: state is in
  Postgres, and an upstream sandbox connection is opened by whichever instance needs it.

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
- **Sleep**: after the idle time with no calls that wake and no agent turn running. The
  sweeper runs in one instance at a time (a Postgres advisory lock).
- **Safety net**: sandboxes are created with the provider's own timeout set to pause, and the
  server keeps extending it while they are in use. If the server dies, the provider pauses
  them anyway.
- **Delete**: when the thread is deleted in T3, when the environment is deleted, or by a
  member from the Sandboxes screen.

## Deployment

- One Docker image runs every part. Environment variables pick the domain, the database and
  the master key.
- The gateway holds long-lived WebSockets, so the server runs as a long-lived process, not as
  serverless functions.
- Each environment has a hostname under a wildcard: `*.berth.example` needs wildcard DNS and
  a wildcard TLS certificate. Locally, `*.localhost` resolves to the machine without setup.
- Postgres is the only stateful dependency. Nothing on the server's disk needs to survive a
  restart.
