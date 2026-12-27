# Server configuration

## Server variables

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Postgres connection URL. Local setup uses port 5433. |
| `T3CLOUD_MASTER_KEY` | At least 32 characters. Generate one with `openssl rand -base64 32`. |
| `T3CLOUD_URL` | The origin browsers, T3 Code and sandboxes use to reach the server. Use HTTPS outside localhost. If a build can’t reach it, the sandbox can receive [model API keys](environments.md#model-api-keys) directly. |
| `PORT` | Server port. Defaults to `8787`. |
| `T3CLOUD_CLIENT_IP_HEADER` | The header in which your reverse proxy sends the client’s address, such as `x-real-ip`. t3cloud limits sign-in attempts per address. The proxy must overwrite any value the client sends. Without this variable everyone behind the proxy shares one limit. Railway sets it up for you. |
| `T3CLOUD_SANDBOX` | The [sandbox provider](sandbox-providers.md) of the deployment. Defaults to `e2b`. Use `local` only for development on localhost. The server then listens on `127.0.0.1` only. |
| `E2B_API_KEY` or [another provider's variables](sandbox-providers.md#one-key-for-the-whole-deployment) | Fallback for organizations without a key when sign-up is closed. With open sign-up each user supplies a key. |
| `T3CLOUD_PREWARM` | On by default. Set to `0` to stop [preparing a sandbox while someone writes](environments.md#how-a-thread-starts). |
| `T3CLOUD_PERSONAL_PROVIDERS` | Set to `1` to enable [personal provider accounts](provider-sign-in.md). Off by default. |
| `T3CLOUD_T3_CONNECT_URL` | Relay for [phone notifications](environments.md#phone-notifications). Defaults to `https://relay.t3.codes`. t3cloud contacts it only when someone opts in. Use HTTPS outside localhost. |
| `TZ` | Server time zone for [scheduled tasks](environments.md#scheduled-tasks) that run at a time of day. For example, set `TZ=Europe/Madrid`. Containers usually use UTC. |

Back up `T3CLOUD_MASTER_KEY` separately from Postgres. Without it, t3cloud can’t decrypt
saved credentials, conversations or other encrypted data.

## Sign-in

| Variable | Value |
| --- | --- |
| `T3CLOUD_SIGNUP` | `closed` by default. Set to `open` to allow anyone to register. |
| `T3CLOUD_ALLOWED_EMAILS` | Comma-separated addresses allowed to register when sign-up is closed. Applies to the first account too. An empty list allows only the first registration. |
| `T3CLOUD_PASSWORD_LOGIN` | Set to `1` for password registration. Requires closed sign-up and a nonempty email list. Register promptly because t3cloud doesn’t verify these addresses. |
| `T3CLOUD_DEV_LOGIN` | Set to `1` for email and password sign-in during development. Requires a localhost or loopback `T3CLOUD_URL`. The server then listens on `127.0.0.1` only. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in to t3cloud. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | [GitHub sign-in](railway.md#sign-in-with-github-instead) to t3cloud. |

[Repository access](environments.md#github-access) uses a separate GitHub App.

| Variable | Value |
| --- | --- |
| `T3CLOUD_GITHUB_APP_VISIBILITY` | `public` by default, so one app covers your personal account and your organizations. Set to `private` to allow installation only on [the account that owns the app](environments.md#app-registration). |
| `T3CLOUD_GITHUB_APP_CLIENT_ID`, `T3CLOUD_GITHUB_APP_CLIENT_SECRET`, `T3CLOUD_GITHUB_APP_PRIVATE_KEY` | Set all three to [share a GitHub App](railway.md#optional-one-github-app-for-everyone). The PEM key accepts literal `\n` for line breaks. |

## Reset a password

Run this where the server runs, with the same environment variables:

```sh
bun apps/server/src/auth/reset-password.ts YOUR-EMAIL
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
build with `--target personal` and set `T3CLOUD_PERSONAL_PROVIDERS=1` at runtime.
Outside Docker, install the official `codex` and `claude` CLIs on the server’s `PATH`.
Connect accounts during setup or in **Credentials → Personal accounts**.

## Local development

[Local setup](../CONTRIBUTING.md#set-up) uses Bash and OpenSSL. It installs dependencies,
creates `.env` with a new master key if the file is missing, and starts Postgres.
Build the web app before starting the server so it can serve `apps/web/dist`.

To work without a sandbox provider, set `T3CLOUD_SANDBOX=local` in `.env` before starting the server.
Setup scripts and terminals run directly on your machine. Only run trusted code.
