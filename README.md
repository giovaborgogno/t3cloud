# t3cloud

t3cloud is a self-hosted server that adds cloud environments to [T3 Code](https://github.com/pingdotgg/t3code).
Each thread runs in its own cloud sandbox, at [E2B](https://e2b.dev) or one of
[12 other providers](docs/sandbox-providers.md). You can close your laptop while the agent works.

t3cloud is unofficial and independent of T3 Tools, Inc.

## Deploy on Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/Afx8pR)

1. Enter your email and deploy the template. Railway creates t3cloud and Postgres.
2. In your Railway project, click the **t3cloud** service. Open the link at the top of the panel.
3. Click **Create one** and register with the same email. Do this right away because
   t3cloud doesn’t verify email addresses.

Railway and your sandbox provider bill separately. See the [Railway guide](docs/railway.md) for passwords,
GitHub sign-in, updates, forks and plan limits.

## Connect T3 Code

![Setting up t3cloud and starting a Claude Code thread from T3 Code](./.github/readme/connect.webp)

1. Choose a [sandbox provider](docs/sandbox-providers.md) and enter its API key. t3cloud
   starts building the `default` environment.
2. Choose Codex or Claude Code and sign in.
3. Connect GitHub and choose which repositories to share.
4. When the build is ready, click **Connect T3 Code**. Open T3 Code Desktop and confirm
   the host, or open T3 Code in your browser.
5. In T3 Code, choose **t3cloud** below the message box and start a thread. Threads with
   no project use the `default` environment.

If Desktop doesn’t open, click **Copy pairing link** and paste it into T3 Code when
adding a remote environment. To connect a phone, scan the QR code in the same dialog. It
needs t3cloud at an address the phone can reach, not localhost. To pair another device, open **Settings → T3 Code connections**.

To work on a repository, open **Configure environment**, [add it from GitHub](docs/environments.md#github-access)
and click **Save and rebuild**. New threads will include it.

## Run locally

Install Bun 1.4.5 and Docker with Compose. Run these commands from the repository root.

```sh
bun run setup
bun run --cwd apps/web build
bun run dev
```

Open [localhost:8787](http://localhost:8787) and create an account. Follow the
[setup steps](#connect-t3-code) above. The local server asks for an OpenAI or
Anthropic API key by default. Threads still run at your sandbox provider.

## Documentation

- [Sandbox providers](docs/sandbox-providers.md)
- [Environments and sandbox sizes](docs/environments.md)
- [Usage and limits](docs/usage.md)
- [Clone, pull requests and issues in T3 Code](docs/environments.md#work-with-it-from-t3-code)
- [Link another machine](docs/environments.md#link-another-machine)
- [MCP servers in threads](docs/environments.md#mcp-servers)
- [Server configuration and Docker](docs/configuration.md)
- [Personal provider accounts](docs/provider-sign-in.md)
- [CLI and MCP](docs/development.md#cli-and-mcp)
- [Architecture and development](docs/development.md)

## License

[MIT](LICENSE). The T3 Code files in `t3/` have their own [MIT license](t3/LICENSE).
