# AGENTS.md

t3cloud (unofficial) gives T3 Code cloud environments: every T3 thread
runs in its own sandbox, at E2B or another provider, built from an environment (repositories, setup script,
variables, network, providers). This file is a map. Why it is this way is in
`docs/decisions/`.

## Layout

- `apps/server`: the one deployable. `src/api` is the REST API at `/t3cloud/v1`, `src/auth`
  is Better Auth at `/t3cloud/auth`, `src/core` holds the use cases, the fleet of sandboxes
  and builds, `src/gateway` speaks T3's protocol (`/ws`, `/api`, `/oauth`,
  `/.well-known`) and decides every method by `inventory.json`, `src/mcp` answers agents at
  `/t3cloud/mcp` with tools generated from the operations, `src/sandbox` has the
  gate every sandbox goes through (`gate.ts`), the providers (`providers.ts`) and their
  adapters (`sdk/`, `local.ts`): E2B has its own, the others go through `sdk/bridge.ts`.
  `src/vault` is the envelope encryption.
- `apps/cli`: the `t3cloud` command, generated from the operations.
- `apps/web`: the UI (Vite, React, TanStack, shadcn on Base UI), served by the server.
- `packages/contract`: operations, schemas, errors and the SDK (`T3CloudClient`). Every
  client (UI, CLI, MCP, other agents) goes through it.
- `packages/db`: Postgres client, Drizzle schema, relations and migrations. The server
  opens the connection and applies migrations on startup.
- `deploy/`: Docker Compose for running a server: t3cloud, Postgres and Caddy.
- `t3/`: T3 Code's contracts vendored at `T3_PIN`. Never edit; run `bun run t3:vendor`.
- `docs/reference/`: generated operation catalog and OpenAPI. Never edit; run
  `bun run generate`.

## Commands

- `bun run setup` once: installs, writes `.env` with a new master key, starts Postgres.
- `bun run db:generate` generates a migration under `packages/db/drizzle` after schema changes.
- `bun run dev`: the server on :8787. `T3CLOUD_SANDBOX=local` runs sandboxes as local
  processes, so everything except the providers themselves works without a key.
- `bun run check`: types, the no-comments rule, generated files, the T3 pin and inventory,
  the web build, and the tests. Run it before every push. `--without-tests` skips the tests.
- `bun run test` or `cd apps/server && bun test test/<file>`: tests need the compose
  Postgres on 5433; each run makes and drops its own database. `bun run test` runs four
  files at a time, slowest first by `apps/server/test/timings.json`. The slowest file sets
  how fast CI can be: split one that grows past the others, then add `--update-timings`.
- `T3CLOUD_LIVE_E2B=1 bun test test/e2b.live.test.ts` from `apps/server`, with `E2B_API_KEY`
  set: the live test against E2B. It costs E2B credits. `test/e2b-link.live.test.ts` moves a
  thread from another machine to E2B the same way.
- `T3CLOUD_LIVE_GITHUB_REPOSITORY=<owner/name>` and `T3CLOUD_LIVE_GITHUB_TOKEN` with
  `bun test test/github-writes.live.test.ts`: opens, reviews, merges and closes real pull
  requests and issues there. Use a throwaway repository.
- `T3CLOUD_LIVE_SANDBOX=<provider> bun test test/sandbox.live.test.ts` from `apps/server`, with
  that provider's variables set: a whole thread on the real service. It costs its credits.
- `bun run t3cloud <command>`: the CLI from source.
- `bun run t3:bump`: moves the T3 pin, the vendored contracts and the inventory to the latest
  T3 nightly. `.github/workflows/t3-nightly.yml` does it every night and opens a pull request.

## Rules

- No comments in t3cloud's own code (`scripts/no-comments.ts` fails the check). Say it in a
  name, a type or a test; reasons go in commit messages and `docs/decisions/`.
- Deny by default. A T3 method or route new at a T3 upgrade starts as `deny`
  (`bun run t3:inventory`); allowing one needs a test in `apps/server/test/gateway.test.ts`.
- Anything that reads or changes tenant data checks the organization, and the thread's
  owner where there is one. `apps/server/test/isolation.test.ts` proves two people cannot
  reach each other's data; extend it with every new operation or method.
- A new operation goes in `packages/contract/src/operations.ts`, its handler in
  `apps/server/src/core/usecases.ts`, then `bun run generate`.
- What a sandbox provider can't do is declared in `packages/contract/src/sandbox-providers.ts`
  and refused, never ignored. `tested` is true only after its live test passed.
- Secrets are sealed with the organization's key before they reach the database and never
  come back out of the API.
