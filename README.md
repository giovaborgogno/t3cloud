# t3cloud

t3cloud is an unofficial, self-hosted server that adds cloud environments to
[T3 Code](https://github.com/pingdotgg/t3code). Each thread runs in its own sandbox.
You can close your laptop while the agent works.

This project is independent of T3 Tools, Inc.

## What you get

- Set up repositories, dependencies and secrets once. New threads use the latest successful build.
- Start a cloud thread or [move one from another machine](docs/environments.md#link-another-machine)
  with your uncommitted changes.
- [Schedule a task](docs/environments.md#scheduled-tasks) and [get a phone notification](docs/environments.md#phone-notifications)
  when an agent finishes or needs you.
- [Read saved conversations](docs/environments.md#sleep-and-wake) while sandboxes sleep.
- [Track sandbox hours and estimated costs](docs/usage.md). Set a monthly budget
  or limit how many sandboxes run at once.

[Deploy on Railway](#deploy-on-railway) or [use Docker Compose](#self-host-with-docker-compose).
You’ll need a sandbox provider and access to Codex or Claude Code.

## Deploy on Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/Afx8pR)

1. Enter your email and deploy the template. Railway creates t3cloud and Postgres.
2. In your Railway project, click the **t3cloud** service. Open the link at the top of the panel.
3. Click **Create one** and register with the same email. Do this right away because
   t3cloud doesn’t verify email addresses.

Railway and your sandbox provider bill separately. See the [Railway guide](docs/railway.md) for passwords,
GitHub sign-in, updates, forks and plan limits.

## Self-host with Docker Compose

Install Bash, OpenSSL and Docker with Compose. Run these commands from the repository root.

```sh
cd deploy
bash setup.sh
docker compose up -d
```

Enter your domain or `localhost`, then your email. With a domain, Caddy sets up HTTPS.
Follow the [self-hosting guide](docs/self-hosting.md) to register and back up your key.

## Connect T3 Code

![Setting up t3cloud and starting a Claude Code thread from T3 Code](./.github/readme/connect.webp)

1. If prompted, choose a [sandbox provider](docs/sandbox-providers.md) and enter its
   API key. t3cloud starts building the `default` environment.
2. Choose Codex or Claude Code. Enter your OpenAI or Anthropic API key, or sign in if
   the server has [personal accounts](docs/provider-sign-in.md) enabled.
3. Connect GitHub and choose which repositories to share, or click **Skip for now**.
4. When the build is ready, click **Connect T3 Code**. Open T3 Code Desktop and confirm
   the host, or open T3 Code in your browser.
5. In T3 Code, choose **t3cloud** below the message box and start a thread. Threads with
   no project use the `default` environment.

If Desktop doesn’t open, click **Copy pairing link** and paste it into T3 Code when
adding a remote environment. To connect a phone, scan the QR code in the same dialog. It
needs t3cloud at an address the phone can reach, not localhost. To pair another device, open **Settings → T3 Code connections**.

To work on a repository, open **Configure environment**, [add it from GitHub](docs/environments.md#github-access)
and click **Save and rebuild**. New threads will include it once the build succeeds.

Your provider can bill for a sandbox as soon as you open the message box. You can
[turn off this preparation step](docs/environments.md#how-a-thread-starts).

## Sandbox providers

Choose a provider for each environment. Tested providers have passed the live
test from build through sleep, wake and deletion. We haven’t verified a full
thread on experimental providers yet.

| Status | Providers |
| --- | --- |
| Tested | E2B, Daytona, Freestyle, Upstash Box, Vercel Sandbox, Superserve, Agent37, Instabox, Docker |
| Experimental | Luxor, Styne, Maritime, Buddy, Boat |

[Compare sizes, network controls and what survives sleep](docs/reference/sandbox-providers.md).
[Docker as a sandbox provider](docs/sandbox-providers.md#docker) runs threads on the server’s
host. Only the operator can enable it.

## Install the CLI

On Linux or macOS (x64 or arm64), the installer checks the binary’s checksum and
puts `t3cloud` in `~/.local/bin`. Make sure that directory is on your `PATH`.

```sh
curl -fsSL https://raw.githubusercontent.com/giovaborgogno/t3cloud/main/scripts/install-cli.sh | sh
```

To choose a release or install directory, export `T3CLOUD_CLI_VERSION` or
`T3CLOUD_INSTALL_DIR` before running the installer.

On Windows x64, download the `.exe` from the [latest release](https://github.com/giovaborgogno/t3cloud/releases/latest).

Replace the URL with your server’s address. Enter the code from the terminal in your browser.

```sh
t3cloud login --url https://t3cloud.example.com
t3cloud help
```

From a source checkout, use `bun run t3cloud` after [local setup](#run-locally).

## Run locally

Install Bun 1.4.5, Bash, OpenSSL and Docker with Compose. Run these commands from the repository root.

```sh
bun run setup
bun run --cwd apps/web build
bun run dev
```

Open [localhost:8787](http://localhost:8787) and create an account. Follow the
[setup steps](#connect-t3-code) above. The local server asks for an OpenAI or
Anthropic API key by default. Threads still run at your sandbox provider.

## Architecture

T3 Code connects to one gateway. The gateway answers some requests itself and checks
who owns a thread before forwarding requests to the T3 Code server in its sandbox.
Postgres stores environments, builds, scheduled tasks and saved conversations.

```mermaid
flowchart LR
    Apps["T3 Code apps"] --> Gateway["t3cloud gateway"]
    Gateway --> DB[("Postgres")]
    Gateway --> A["Sandbox A · Thread A"]
    Gateway --> B["Sandbox B · Thread B"]
```

## Security

Each person has a separate organization. Its key encrypts credentials, secret
variables, saved conversations and scheduled prompts. Back up the server’s
master key separately from Postgres.

The [model relay](docs/environments.md#model-api-keys) keeps shared API keys
on the server when possible. Code in a sandbox can spend through the relay
and read any credentials it receives. Only run code you trust. Read the
[security policy](SECURITY.md) before opening access to others.

## Documentation

- [Sandbox providers](docs/sandbox-providers.md)
- [Environments and sandbox sizes](docs/environments.md)
- [Usage and limits](docs/usage.md)
- [Clone, pull requests and issues in T3 Code](docs/environments.md#work-with-it-from-t3-code)
- [Link another machine](docs/environments.md#link-another-machine)
- [MCP servers in threads](docs/environments.md#mcp-servers)
- [Self-host with Docker Compose](docs/self-hosting.md)
- [Server configuration and Docker](docs/configuration.md)
- [Personal provider accounts](docs/provider-sign-in.md)
- [CLI and MCP](docs/development.md#cli-and-mcp)
- [Architecture and development](docs/development.md)

## Project

[Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) ·
[Report a vulnerability](SECURITY.md) · [Changelog](CHANGELOG.md) · [Releases and updates](docs/releases.md)

## License

[MIT](LICENSE). The T3 Code files in `t3/` have their own [MIT license](t3/LICENSE).
