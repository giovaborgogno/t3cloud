# berth

Cloud environments for [T3 Code](https://github.com/pingdotgg/t3code). You describe an
environment once: its repositories (none, one or several), a setup script, variables and
secrets, the hosts it may reach, and the agent providers it offers. berth builds it into a
snapshot. Every thread you start in it gets its own sandbox from that snapshot, so nothing
is cloned or installed again. A sandbox sleeps when the thread goes quiet and wakes, with its
disk, when you come back.

T3 Code pairs with berth once, like any other environment. Each environment, or each of its
repositories, shows up as a project.

Unofficial. Not affiliated with or endorsed by T3 Tools, Inc.

## How it works

- **One server, no T3 on it.** berth speaks T3's protocol itself. Every one of T3's 279
  methods and 74 routes has a policy: answered by berth, forwarded to the sandbox of a
  thread you own, or refused. Anything new in T3 is refused until someone classifies it.
- **A sandbox per thread** on [E2B](https://e2b.dev), started from the environment's latest
  good build. No public traffic reaches it; berth talks to it with E2B's traffic token.
- **Nothing of your threads is stored on berth.** History lives in the thread's sandbox.
  berth keeps which threads exist and who owns them.
- **Many people, one deployment.** Each person has their own organization, their own E2B
  key and their own data key. Secrets are sealed with that key (AES-256-GCM), which is
  wrapped by `BERTH_MASTER_KEY`.
- **One contract.** The web UI, the `berth` CLI, `berth mcp` and the REST API at
  `/berth/v1` are the same operations ([catalog](docs/reference/operations.json),
  [OpenAPI](docs/reference/openapi.json)).

The design, with its reasons, is in [docs/design](docs/design/README.md).

## Run it

You need Bun 1.4.5, Docker (for Postgres) and an E2B API key.

```sh
bun run setup          # installs, writes .env with a new master key, starts Postgres
# put your E2B key in .env (E2B_API_KEY), then
bun run dev            # http://localhost:8787
```

Sign in, create an environment, and use **Connect T3 Code** to get a pairing link. The
first build in an E2B team also builds berth's E2B template, once.

Without an E2B key, `BERTH_SANDBOX=local` runs sandboxes as processes on your machine, for
development only.

### Configuration

| Variable | |
| --- | --- |
| `DATABASE_URL` | Postgres |
| `BERTH_MASTER_KEY` | 32+ characters. Keep it: without it nothing stored can be read |
| `BERTH_URL` | The public URL T3 and browsers use |
| `BERTH_SIGNUP` | `closed` (default: the first person, then `BERTH_ALLOWED_EMAILS`) or `open` |
| `E2B_API_KEY` | The deployment's E2B key, used when sign-up is closed. With open sign-up each person sets their own |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Sign-in |
| `BERTH_DEV_LOGIN=1` | Email and password sign-in, for development |

### Docker

```sh
docker build -t berth .
docker run -p 8787:8787 --env-file .env berth
```

## CLI and MCP

```sh
bun run berth login --url https://berth.example.com
bun run berth environments create --name api --repositories '[{"url":"acme/api"}]'
bun run berth builds logs <id> --follow
bun run berth connections create        # a T3 pairing link
BERTH_API_KEY=... bun run berth mcp      # berth's tools over MCP on stdio
```

## Develop

`bun run check` runs types, the no-comments rule, the generated references, the T3 pin and
inventory, and the tests. See [AGENTS.md](AGENTS.md).

## License

MIT. `t3/` is T3 Code's, under its MIT license.
