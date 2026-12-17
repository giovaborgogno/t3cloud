# Stack and repository

## Choices

| Layer         | Choice                                                                                            | Why                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Runtime       | Bun, TypeScript                                                                                   | v1 runs on it; one runtime for server, CLI and tests; `bun build --compile` for a CLI binary.               |
| Effect system | Effect 4, the version T3's contracts use at the pin                                               | The gateway must use T3's contracts, which are Effect Schema; one schema system across berth.               |
| Contract      | Effect Schema + `HttpApi`                                                                         | One definition gives the REST API, its OpenAPI document and the typed SDK every client uses (below).        |
| Database      | Postgres, Drizzle 1.0 (RC today)                                                                  | v1 already uses it; migrations in the repository.                                                           |
| Auth          | Better Auth with the organization, API key, device authorization and MCP plugins, Drizzle adapter | Open source and runs inside berth, so self-hosting needs no third-party account (Clerk would).              |
| Sandboxes     | E2B, behind a provider interface                                                                  | Pause and resume with disk, snapshots, egress rules with header injection. Others can follow.               |
| Web UI        | Vite, React 19, TanStack Router and Query, Tailwind, shadcn/ui                                    | A static app the server serves; shadcn components are source in the repository, easy for agents to edit.    |
| CLI           | Effect's `cli` module, calling the API through the SDK                                            | Same schemas and errors as the server; no logic of its own.                                                 |
| MCP           | Effect's `McpServer` (`effect/ai`), calling the API through the SDK                               | Tools generated from the contract; no logic of its own.                                                     |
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
patch). v2 needs a clean way to build and ship them: depend on a published
`@t3tools/contracts` if T3 publishes one, or vendor the package at the pin and build it as
part of berth. Whether T3's Effect patch matters to berth is a phase 0 finding.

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
├── AGENTS.md                  map of the repository for agents
├── apps/
│   ├── server/                the deployable: control-plane API, auth, MCP, gateway, workers, static UI
│   ├── web/                   the UI (Vite, React, shadcn)
│   └── cli/                   the `berth` command (also `berth mcp` over stdio)
├── packages/
│   ├── contract/              operations: schemas, errors, permissions, HTTP and CLI and MCP metadata
│   ├── core/                  use cases against ports; no I/O of its own
│   ├── db/                    Drizzle schema, migrations, repositories
│   ├── auth/                  Better Auth configuration and access control
│   ├── vault/                 envelope encryption
│   ├── sandbox/               provider interface, E2B driver, in-memory fake for tests
│   ├── gateway/               T3 protocol: inventory, policies, native handlers, routing
│   └── sdk/                   typed client from the contract, used by web, CLI and MCP
├── t3/                        T3 pin, generated inventory, template definition
├── docs/
│   ├── design/                this document
│   ├── decisions/             ADRs
│   └── reference/             generated: OpenAPI, CLI reference, MCP tool list
└── .agents/skills/            procedures: add an operation, upgrade T3, add a provider driver
```

Dependencies point inward: apps depend on packages; `core` depends on `contract` and on port
interfaces only; drivers (`db`, `sandbox`, `vault`) implement ports and are provided as
Effect layers in `apps/server`.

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

The REST API is the only way in. The web UI, the CLI and the MCP server are its clients,
all through the same SDK, so they cannot do anything the API does not allow. Effect gives
the REST server, the OpenAPI document and the SDK from `HttpApi`. The CLI commands and MCP
tools are generated by berth's own code walking the same operation list, and each one is a
single SDK call:

```
          packages/contract (operations)
                     │
         ┌───────────┴────────────┐
         ▼                        ▼
   REST API (HttpApi)        SDK (HttpApiClient)  ── OpenAPI document (generated)
         │                        │
         ▼                        ├── web UI
   packages/core use cases        ├── CLI: one command per operation
                                  └── MCP: one tool per operation
```

- The web UI has no private endpoints.
- The CLI prints human output by default and the operation's output schema with `--json`, so
  agents can parse it. Errors are typed and map to exit codes.
- The MCP server runs two ways, both calling the API with the caller's own credential:
  - `berth mcp` over stdio, inside the CLI and with its login, for local agents;
  - a hosted endpoint at `/mcp` for remote clients. It is the same tool set, authorized with
    OAuth, and it calls the API with that token.
- A parity test fails if an operation lacks a route, a CLI command or an MCP decision, or if
  the generated references in `docs/reference/` are stale.

Operations at the start (all scoped to the caller's organization):

| Group        | Operations                                                       |
| ------------ | ---------------------------------------------------------------- |
| organization | get, update, set sandbox account, members, invitations, API keys |
| credentials  | list, create, rotate, delete (values write-only)                 |
| environments | list, get, create, update, delete                                |
| builds       | list, get, logs (stream), start, cancel                          |
| connections  | create pairing link, list, revoke                                |
| threads        | list (metadata only), get, delete                                |
| sandboxes    | list, get, sleep, wake, delete                                   |
| activity     | list audit events                                                |

## Web UI

- A static build served by the server at the root domain; it calls `/api/v1` and
  `/api/auth` with the session cookie.
- Server state through TanStack Query over the sdk; forms validated with the contract's
  schemas, so the UI and the API agree on every rule.
- Live updates (build logs, sandbox states) over server-sent events from the API.

## CLI

```
berth login                         device code sign-in
berth org use acme
berth env create --name acme-api --repo github.com/acme/api --repo github.com/acme/web --setup ./setup.sh
berth env build acme-api --follow   streams the build log
berth connect acme-api              prints a pairing link and a QR code
berth sandboxes list --json
berth mcp                           MCP over stdio for local agents
```

## Repository rules for agents

- `AGENTS.md` at the root is a map; each package has its own with its rules and commands.
- One command checks everything: `bun run check` (types, lint, tests, generated references
  up to date, T3 inventory complete).
- Generated files are committed and checked: OpenAPI, CLI reference, MCP tool list, T3
  inventory. An agent reads them instead of guessing.
- Tests run without network by default: the sandbox fake and a local Postgres. Tests against
  E2B run only with a key.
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
