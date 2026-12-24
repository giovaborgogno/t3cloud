# Server configuration

t3cloud was first called berth. The `BERTH_*` variables, `/berth` paths and `@berth/*`
packages keep the old name for compatibility.

## Server variables

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Postgres connection URL. Local setup uses port 5433. |
| `BERTH_MASTER_KEY` | At least 32 characters. Generate one with `openssl rand -base64 32`. |
| `BERTH_URL` | The origin browsers and T3 Code use to reach the server. Use HTTPS outside localhost. |
| `PORT` | Server port. Defaults to `8787`. |
| `BERTH_CLIENT_IP_HEADER` | The header in which your reverse proxy sends the client’s address, such as `x-real-ip`. t3cloud limits sign-in attempts per address. The proxy must overwrite any value the client sends. Without this variable everyone behind the proxy shares one limit. Railway sets it up for you. |
| `E2B_API_KEY` | Fallback for organizations without a key when sign-up is closed. With open sign-up each user supplies a key. |
| `BERTH_SANDBOX` | Defaults to `e2b`. Use `local` only for development on localhost. The server then listens on `127.0.0.1` only. |
| `BERTH_PERSONAL_PROVIDERS` | Set to `1` to enable [personal provider accounts](provider-sign-in.md). Off by default. |

Back up `BERTH_MASTER_KEY` separately from Postgres. Without it, t3cloud can’t decrypt
saved credentials or other encrypted data.

## Sign-in

| Variable | Value |
| --- | --- |
| `BERTH_SIGNUP` | `closed` by default. Set to `open` to allow anyone to register. |
| `BERTH_ALLOWED_EMAILS` | Comma-separated addresses allowed to register when sign-up is closed. Applies to the first account too. An empty list allows only the first registration. |
| `BERTH_PASSWORD_LOGIN` | Set to `1` for password registration. Requires closed sign-up and a nonempty email list. Register promptly because t3cloud doesn’t verify these addresses. |
| `BERTH_DEV_LOGIN` | Set to `1` for email and password sign-in during development. Requires a localhost or loopback `BERTH_URL`. The server then listens on `127.0.0.1` only. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in to t3cloud. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | [GitHub sign-in](railway.md#sign-in-with-github-instead) to t3cloud. |

[Repository access](environments.md#github-access) uses a separate GitHub App.

| Variable | Value |
| --- | --- |
| `BERTH_GITHUB_APP_VISIBILITY` | `private` by default. Set to `public` to allow installations on other accounts. |
| `BERTH_GITHUB_APP_CLIENT_ID`, `BERTH_GITHUB_APP_CLIENT_SECRET`, `BERTH_GITHUB_APP_PRIVATE_KEY` | Set all three to [share a GitHub App](railway.md#optional-one-github-app-for-everyone). The PEM key accepts literal `\n` for line breaks. |

## Reset a password

Run this where the server runs, with the same environment variables:

```sh
bun apps/server/src/auth/reset-password.ts you@example.com
```

It prints a new password. It also ends that person’s sessions and removes their API keys
and T3 Code connections. Restart the server to close connections that are open.

## Docker

Create a deployment `.env` with a Postgres URL reachable from the container. Set the
master key and public origin, then configure sign-in.

```sh
docker build -t t3cloud .
docker run -p 127.0.0.1:8787:8787 --env-file .env t3cloud
```

Put an HTTPS reverse proxy in front of it. Development sign-in and local sandboxes don’t
work in Docker because the server only listens inside the container.

The default image accepts provider API keys. For account sign-in on a private server,
build with `--target personal` and set `BERTH_PERSONAL_PROVIDERS=1` at runtime.
Outside Docker, install the official `codex` and `claude` CLIs on the server’s `PATH`.
Connect accounts during setup or in **Credentials → Personal accounts**.

## Local development

[Local setup](../README.md#run-locally) uses Bash and OpenSSL. It installs dependencies,
creates `.env` with a new master key if the file is missing, and starts Postgres.
Build the web app before starting the server so it can serve `apps/web/dist`.

To work without E2B, set `BERTH_SANDBOX=local` in `.env` before starting the server.
Setup scripts and terminals run directly on your machine. Only run trusted code.
