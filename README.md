# t3cloud

t3cloud is an unofficial, self-hosted server that adds cloud environments to
[T3 Code](https://github.com/pingdotgg/t3code). Each thread gets its own sandbox, with its
own CPU, memory and disk. Threads don’t share a VM or use your computer’s resources.

This project is independent of T3 Tools, Inc.

![Setting up t3cloud and starting a thread from T3 Code](./.github/readme/connect.webp)

- Choose **t3cloud** under **Run on** in T3 Code, or [move a thread](docs/environments.md#link-another-machine)
  from your machine with its uncommitted changes.
- [Ask your agent to set up the environment](docs/environments.md#let-an-agent-set-it-up)
  and approve the changes in the chat. New threads start from the latest successful build.
- [Schedule tasks](docs/environments.md#scheduled-tasks) and [get a phone notification](docs/environments.md#phone-notifications)
  when an agent finishes or needs you.
- Sandboxes sleep when idle and wake when you send a message. You can
  [read a saved conversation](docs/environments.md#sleep-and-wake) while its sandbox sleeps,
  or after the provider deletes it.
- Use Claude or Codex with [your Claude or ChatGPT subscription](docs/provider-sign-in.md)
  or an [API key](docs/environments.md#model-api-keys).
- On Instabox, an environment can run [t3os](docs/environments.md#system): each agent gets its own screen
  with Chrome, so it can open your app and try it.

## Deploy on Railway

You need a [sandbox provider](#sandbox-providers) account and a Claude or ChatGPT subscription, or an API key.

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/Afx8pR)

1. Enter your email and deploy the template. Railway creates t3cloud and Postgres.
2. Open the **t3cloud** service in Railway and follow the link at the top of the panel.
3. Click **Create one** and register with the same email right away.
   t3cloud doesn’t verify email addresses.

See the [Railway guide](docs/railway.md) for passwords, GitHub sign-in and updates.
To run it on your own server, [use Docker Compose](docs/self-hosting.md).

## Connect T3 Code

1. Choose a sandbox provider and enter the credentials it asks for. t3cloud starts
   building the `default` environment.
2. Choose Claude or Codex and sign in. With Docker Compose, enter an API key or
   [enable personal accounts](docs/self-hosting.md#personal-accounts).
3. Connect GitHub and choose which repositories to share.
4. When the build is ready, click **Connect T3 Code**. Open T3 Code Desktop and confirm
   the host, or open T3 Code in your browser. On a phone, scan the QR code.
5. In T3 Code, choose **t3cloud** below the message box and start a thread.

If Desktop doesn’t open, click **Copy pairing link** and paste it into T3 Code when
adding a remote environment.

To work on a repository, open **Configure environment**, [add it from GitHub](docs/environments.md#github-access)
and click **Save and rebuild**. New threads include it once the build succeeds.

## Costs

Railway and your sandbox provider bill separately. Builds use sandbox time, and t3cloud
[prepares a sandbox](docs/environments.md#how-a-thread-starts) when you open a new thread’s
message box. You can turn that off.

[Usage](docs/usage.md) shows sandbox hours and estimated costs. You can set a monthly budget
and limit how many sandboxes run at once. Agents already working can exceed the budget.

## Sandbox providers

Each environment can use a different provider and [sandbox size](docs/environments.md#sandbox-size).
We haven’t verified a full thread on experimental providers yet.

| Status | Providers |
| --- | --- |
| Tested | E2B, Daytona, Freestyle, Upstash Box, Vercel Sandbox, Superserve, Agent37, Instabox, Docker |
| Experimental | Luxor, Styne, Maritime, Buddy, Boat |

[Compare providers](docs/reference/sandbox-providers.md)

## Security

Credentials are encrypted on your server. Back up `T3CLOUD_MASTER_KEY` separately from Postgres.
Agents can read the credentials their sandbox receives, so only run code you trust.
Read the [security policy](SECURITY.md) before giving others access.

## Documentation

- [Environments](docs/environments.md) and [MCP servers](docs/environments.md#mcp-servers)
- [Server configuration](docs/configuration.md)
- [Install the CLI](docs/releases.md#install-the-cli) and [use it or the MCP server](docs/development.md#cli-and-mcp)
- [Architecture and development](docs/development.md)
- [Releases and updates](docs/releases.md)

To run t3cloud locally, follow the [contributing guide](CONTRIBUTING.md#set-up).

## License

[MIT](LICENSE). The T3 Code files in `t3/` have their own [MIT license](t3/LICENSE).
