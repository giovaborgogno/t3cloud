# Contributing to t3cloud

For a bug, include the shortest steps that show it. Send a problem to
[T3 Code](https://github.com/pingdotgg/t3code) only if you can reproduce it without
t3cloud. If you’re unsure, start here. [Report security problems privately](SECURITY.md).

Read the [code of conduct](CODE_OF_CONDUCT.md) and the [map of the repository](AGENTS.md).

## Set up

Install Bun 1.4.5, Docker with Compose, Bash and OpenSSL. From the repository root, run

```sh
bun run setup
bun run --cwd apps/web build
bun run dev
```

Setup installs dependencies, creates `.env` if it’s missing and starts Postgres on
port 5433. Open [localhost:8787](http://localhost:8787) and create an account.

To work without a sandbox provider, set `T3CLOUD_SANDBOX=local` in `.env` and restart
the server. Setup scripts and terminals then run directly on your machine.
Only use code you trust.

## Run the tests

Keep Postgres running. From the repository root, run one file or the whole suite.

```sh
(cd apps/server && bun test test/gateway.test.ts)
bun run test
```

`bun run test` runs four files at a time. Run `bun run check` before pushing.
It checks types, project rules, generated files, the T3 pin and gateway inventory,
builds the web app and runs the tests. Use `bun run check --without-tests` to skip
the tests while you work.

CI runs the checks and tests in parallel on every pull request. Live provider
tests cost credits and never run in CI.

## Make a change

- Keep comments out of t3cloud’s code. Use a name, a type or a test to explain what
  happens. Explain why in the commit message. For a choice with lasting consequences,
  add a [decision record](docs/decisions/README.md). Write a new record to replace an old one.
- Check the organization and, for a thread, its owner. For every new operation or
  method, extend the [isolation tests](apps/server/test/isolation.test.ts) to show
  that a second person can’t reach the first person’s data.
- New T3 methods and routes start as `deny`. Run `bun run t3:inventory` and add a
  [gateway test](apps/server/test/gateway.test.ts) before allowing one.
- Regenerate `docs/reference/` with `bun run generate` and `t3/` with
  `bun run t3:vendor`. Don’t edit either by hand. For schema changes, run
  `bun run db:generate` and review the SQL.
- Follow the [development guide](docs/development.md#contributing) to add an
  operation or a sandbox provider. Declare provider limits and refuse unsupported
  settings. Set `tested: true` only after the live test passes on the real service.

## Open a pull request

Keep it to one change. Explain the problem, what someone will see afterwards and how
you checked it. For a bug, include a test that fails before the fix. For a UI change,
include a screenshot when it helps. Call out any migration or new configuration.

AI-assisted changes are welcome. Read the whole diff, make sure you can explain it
and test it yourself. Remove credentials and private data from examples and logs.
