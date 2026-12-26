# Security policy

## Report a vulnerability

Open the repository’s **Security** tab and choose
[**Report a vulnerability**](https://github.com/giovaborgogno/t3cloud/security/advisories/new).
Never report a vulnerability in a public issue or pull request.

Include the version, how you deployed it, steps to reproduce the problem and what
access you gained. Use accounts you control. Remove keys, tokens, pairing links
and other people’s data from the report.

Only the latest release receives security fixes.

## What to report

- Reading or changing another person’s data.
- Getting secrets out of the vault without authorization, including through an API response.
- Escaping from a sandbox to the t3cloud server or its host.
- Bypassing a gateway policy, an ownership check or a required approval.

If you’re unsure whether something is a vulnerability, report it privately.

## Run a server safely

- Use HTTPS outside localhost. Set `T3CLOUD_URL` to the origin your clients use.
  If you set `T3CLOUD_CLIENT_IP_HEADER`, have the proxy overwrite that header.
- Back up `T3CLOUD_MASTER_KEY` separately from Postgres. Each person has a separate
  organization. The master key protects the organization keys that encrypt saved
  credentials, secret variables, conversations and scheduled prompts. A restore
  needs the original key.
- Keep `T3CLOUD_SIGNUP=closed`. Set `T3CLOUD_ALLOWED_EMAILS` before exposing the
  server. An empty list allows the first registration. With password sign-up,
  register promptly because t3cloud doesn’t verify the address.
- Give the server access to the Docker socket only if you trust it with root
  access to the host. The [Docker sandbox provider](docs/sandbox-providers.md#docker)
  needs that access. Running the server in Docker alone doesn’t require it.
  Use `T3CLOUD_SANDBOX=local` only for development. It runs code directly on the host.

## What a sandbox can read by design

Code in a build or thread can read the credentials and variables it receives.
Manual credentials can reach setup scripts. Only run code you trust and grant
the least access it needs.

- A [model relay token](docs/environments.md#model-api-keys) can spend on the
  organization’s saved model keys while its sandbox runs. Custom endpoints or
  an unreachable server can put the keys themselves in the sandbox.
- A thread’s [GitHub token](docs/environments.md#github-access) can reach every
  repository shared by your account and the app, even if the environment clones none.
  With **Workflows** write access, code in the thread can push changes to
  `.github/workflows/` as you. Anyone who can run code there could read the
  [Actions secrets available to those workflows](docs/environments.md#app-registration).
- Threads can read the access tokens they receive for [personal accounts](docs/provider-sign-in.md)
  and [MCP servers](docs/environments.md#mcp-servers). Refresh tokens stay on the server.
  Disconnecting an account can leave credentials in existing sandboxes.
- Through [t3cloud’s MCP tools](docs/decisions/0013-agents-manage-t3cloud-and-ask-in-the-chat.md),
  code in a thread can read names, setup scripts, build logs and plain variables
  across its owner’s organization. Changes require approval. A compromised T3
  server in the sandbox could misrepresent what you’re approving.
- On [providers with public sandbox URLs](docs/reference/sandbox-providers.md),
  only T3 Code’s own sign-in protects the sandbox endpoint.
