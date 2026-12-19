# Stack and repository

## Choices

| Layer         | Choice                                                                                            | Why                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Runtime       | Bun, TypeScript                                                                                   | v1 runs on it; one runtime for server, CLI and tests; `bun build --compile` for a CLI binary.               |
| Effect system | Effect 4, the version T3's contracts use at the pin                                               | The gateway must use T3's contracts, which are Effect Schema; one schema system across berth.               |
| Contract      | Effect Schema + [berth operations](../decisions/0002-own-operation-layer.md)                     | One definition gives the REST API, its OpenAPI document and the typed SDK every client uses (below).        |
| HTTP         | [Effect HTTP on Bun](../decisions/0006-http-routing.md)                                          | One router for the web UI, Better Auth, the REST API and T3's HTTP and WebSocket endpoints.                  |
| Database      | Postgres, Drizzle 1.0 (RC today)                                                                  | v1 already uses it; migrations in the repository.                                                           |
| Auth          | Better Auth with the organization, API key and device authorization plugins, Drizzle adapter         | Open source and runs inside berth, so self-hosting needs no third-party account (Clerk would).              |
| Sandboxes     | E2B, behind a provider interface                                                                  | Pause and resume with disk, snapshots, egress allowlists. Others can follow.                            |
| Web UI        | Vite, React 19, TanStack Router and Query, Tailwind, shadcn/ui                                    | A static app the server serves; shadcn components are source in the repository, easy for agents to edit.    |
| CLI           | Effect's `cli` module, calling the API through the SDK                                            | Same schemas and errors as the server; no logic of its own.                                                 |
| MCP           | Effect's `McpServer` (`effect/ai`), calling the API through the SDK                               | Tools generated from the contract; no logic of its own.                                                     |
| Monorepo      | Bun workspaces, `bun run --filter`                                                                | Bun links the local packages and runs workspace scripts from the repository root.                          |
| Packaging     | One Docker image                                                                                  | Self-hostable; the only dependency is Postgres.                                                             |

### Alternative considered: oRPC and Zod

oRPC defines a contract once and serves RPC, OpenAPI and, with `@orpc/mcp` (beta), MCP
tools; it accepts any Standard Schema library. It is more familiar than Effect to most people
and agents. It loses here because the gateway is Effect and must use T3's Effect Schema
contracts: two schema systems and two error models in one server. Effect Schema implements
Standard Schema, so this choice can be revisited if Effect's HTTP or MCP tooling falls short
in phase 0.

### Getting T3's contracts and Effect

v1 reaches T3's contracts through a checkout of T3 Code at the pin (`scripts/setup.sh`) and
symlinks into its `node_modules`, including T3's patched Effect (`effect@4.2.0` with a pnpm
patch). `@t3tools/contracts` is a private package (`"private": true`), so it cannot be a
dependency. v2 commits a copy of it at the pin under `t3/`, with T3's MIT license:

- `bun run t3:vendor` copies it from the pinned commit, and a check fails when the copy and
  `T3_PIN` disagree. Installs, tests and the Docker build then need no network.
- `bun run t3:upgrade` moves the pin, vendors, regenerates the inventory and lists the
  methods and routes with no policy, so classifying them is the only manual step.
- T3's patch to Effect only backports MCP error codes in type declarations. Phase 0 checks
  whether the contracts type-check without it, and drops it if they do.

### UI libraries

- **shadcn/ui** is the base: forms, tables, dialogs, tabs, toasts. Its components are built
  on Base UI, shadcn's default for new projects since July 2026
  (ui.shadcn.com/docs/changelog/2026-07-base-ui-default).
- **State:** TanStack Query holds everything that comes from the API. No client state
  library until a screen needs one.
- **Vercel's UI SDK** (Vercel Labs, beta, headless behaviors with React, Vue, Svelte and
  other adapters, made to be used by coding agents): a candidate for interaction behaviors
  shadcn lacks. Its docs say nothing about shadcn, and its APIs may change before general
  availability. Evaluate it in phase 0; do not build on it yet.
- **AI Elements** (Vercel, shadcn-based components for AI SDK chat interfaces): not needed
  while berth has no chat of its own; T3 Code is the chat. Revisit if berth adds an assistant
  to its UI.

## Repository layout

```
berth/
├── AGENTS.md                  map of the repository for agents (CLAUDE.md imports it)
├── apps/
│   ├── server/                the deployable: API, auth, gateway, workers, static UI
│   │   └── src/
│   │       ├── server.ts      dependency wiring and process lifecycle
│   │       ├── http.ts        HTTP routes and the web UI
│   │       ├── api/           REST contract adapter and typed handlers
│   │       ├── core/          use cases, builds and sandbox lifecycle
│   │       ├── auth/          Better Auth configuration and access control
│   │       ├── vault/         envelope encryption
│   │       ├── sandbox/       E2B driver and an in-memory fake
│   │       └── gateway/       T3 protocol: inventory, policies, native handlers, routing
│   ├── web/                   the UI (Vite, React, shadcn/ui)
│   └── cli/                   the `berth` command, including `berth mcp`
├── packages/
│   ├── contract/              operations, schemas, errors, permissions, and the SDK
│   └── db/                    Postgres client, schema, relations and migrations
├── t3/                        T3 pin, vendored contracts, generated inventory, template
├── docs/
│   ├── design/                this document
│   ├── decisions/             ADRs
│   └── reference/             generated: the operation catalog and OpenAPI
└── .agents/skills/            procedures, first-party and pinned third-party
```

The web UI and CLI depend on `@berth/contract`. The server also uses `@berth/db` to open
Postgres and apply migrations, and imports tables and stored types from `@berth/db/schema`.
The database package takes its resource defaults from the contract. The server owns the
connection lifetime, tenant checks and queries for each use case.

## The contract

Every capability is one operation in `packages/contract`. An operation declares:

- an id (`environments.create`), a summary and a description written for both people and
  agents;
- input, output and error schemas (Effect Schema);
- the permission it needs;
- its HTTP method and path;
- its CLI command path (`berth env create`) and which input fields become positional
  arguments;
- whether it is an MCP tool, and its hints (read-only, destructive, idempotent).

The web UI, CLI and MCP server call the REST API through `BerthClient`. Effect HTTP
registers the paths declared by the operations. Each operation ID maps to a handler
whose input and output types come from its schemas. The CLI and MCP server walk the same
operation list. The reference generator writes the catalog and OpenAPI document.

```
                   packages/contract
             ┌─────────────┼──────────────┐
             ▼             ▼              ▼
       REST adapter    BerthClient     OpenAPI and catalog
             │             ├── web UI
             ▼             ├── CLI
      server/src/core      └── MCP
```

- The web UI has no private endpoints.
- The MCP server is `berth mcp`, over stdio, inside the CLI and with its credential. It
  runs on the person's machine, which has no database or keys, so it can only call the API.
  A hosted `/mcp` with OAuth comes when a remote client needs it. It will live in the server
  and call the core use cases directly, as the REST handlers do; permissions are checked in
  the core, so both paths enforce the same rules.
- The CLI command path comes from the operation id (`environments.create` is
  `berth environments create`, with `env` as an alias), so there is one name per thing.
- One generated catalog of operations (`docs/reference/operations.json`) feeds the OpenAPI
  document, the CLI help and the MCP tool list. A check fails when it is stale.

Conventions every operation follows, so an agent can rely on them:

- **One error shape** in REST, `--json` and MCP: a stable `code`, a `message` and
  `retryable`. Each code maps to one CLI exit code.
- **Headless first.** `BERTH_API_KEY` authenticates any command; `--org` or `BERTH_ORG`
  picks the organization (no hidden "current organization" for agents). With no terminal,
  nothing prompts; destructive commands need `--yes`.
- **Safe to retry.** Creating operations take an idempotency key. `builds.start` returns the
  running build if there is one.
- **Long work is polled.** `builds.get` returns the status and a log cursor, `builds.logs`
  returns the lines after a cursor, and `--wait` in the CLI polls and exits with the build's
  result.

Operations at the start (all scoped to the caller's organization):

| Group        | Operations                                               |
| ------------ | -------------------------------------------------------- |
| account      | get, set sandbox account, API key                        |
| credentials  | list, create, rotate, delete (values write-only)         |
| environments | list, get, create, update, delete                        |
| builds       | list, get, logs (after a cursor), start                  |
| connections  | create pairing link, list, revoke                        |
| threads      | list (metadata only), get, delete                        |
| sandboxes    | get (state, last wake, last error), logs, sleep, wake    |

Teams add members and invitations; an audit log comes when a team asks for it.

## Web UI

- A static build served by the server on the same host; it calls `/berth/v1` and
  `/berth/auth` with the session cookie.
- Server state through TanStack Query over the sdk; forms validated with the contract's
  schemas, so the UI and the API agree on every rule.
- Live state (build logs, sandbox states) by polling with TanStack Query.

## CLI

```
berth login                         device code sign-in (agents use BERTH_API_KEY)
berth env create --name acme-api --repo github.com/acme/api --repo github.com/acme/web --setup ./setup.sh
berth builds start acme-api --wait  polls until the build ends; exit code says how
berth connect acme-api              prints a pairing link
berth threads list --json
berth mcp                           MCP over stdio for local agents
```

## Repository rules for agents

- `AGENTS.md` at the root is a map; each package has its own with its rules and commands.
- One command checks everything: `bun run check` (types, lint, tests, generated references
  up to date, T3 inventory complete).
- Generated files are committed and checked: OpenAPI, CLI reference, MCP tool list, T3
  inventory. An agent reads them instead of guessing.
- The local loop: `docker compose up` starts Postgres; `bun run dev` starts the server and
  the UI with the in-memory sandbox fake and seeded environments, so every screen works
  without an E2B key. Starting a real thread needs a sandbox, so it needs an E2B key.
- Tests run without network by default: the sandbox fake and a local Postgres. Tests against
  E2B run only with a key.
- The v2 image holds the server and the static UI only. Agent CLIs live in the sandbox
  template.
- Procedures live as skills in `.agents/skills/`: add an operation, upgrade T3, add a
  sandbox provider, add a credential preset.
- Third-party skills are installed with the `skills` CLI and pinned in `skills-lock.json`
  (`bun run skills:install` restores them, `bun run skills:update` updates them). Never edit
  them by hand. The UI ones are Emil Kowalski's (`emilkowalski/skills`) and
  `make-interfaces-feel-better` (`jakubkrehel/make-interfaces-feel-better`).
- When a skill's advice conflicts with this document, this document wins.
- pstack (`cursor/plugins`) is declared in `.claude/settings.json` as a Claude Code plugin.
  Each person installs it once (`claude plugin install pstack@cursor-plugins --scope
  project`); in Cursor, `/add-plugin pstack`.
- Decisions with lasting consequences get an ADR in `docs/decisions/`.
- No code comments (as in v1): say it in names, types, tests, ADRs or commit messages.
