# t3cloud

> **Unofficial.** t3cloud is a community project. It is not affiliated with, endorsed by, or
> maintained by T3 Tools, Inc.

Cloud environments for [T3 Code](https://github.com/pingdotgg/t3code). You describe an
environment once: its repositories (none, one or several), a setup script, variables and
secrets, the hosts it may reach, and the agent providers it offers. t3cloud builds it into a
snapshot. Every thread you start in it gets its own sandbox from that snapshot, so nothing
is cloned or installed again. A sandbox sleeps when the thread goes quiet and wakes, with its
disk, when you come back.

T3 Code pairs with t3cloud once, like any other environment. Each environment, or each of its
repositories, shows up as a project.

## How it works

- **One server, no T3 on it.** t3cloud speaks T3's protocol itself. Every one of T3's 283
  methods and 72 routes has a policy: answered by t3cloud, forwarded to the sandbox of a
  thread you own, or refused. Anything new in T3 is refused until someone classifies it.
- **A sandbox per thread** on [E2B](https://e2b.dev), started from the environment's latest
  good build. No public traffic reaches it; t3cloud talks to it with E2B's traffic token.
- **Nothing of your threads is stored on t3cloud.** History lives in the thread's sandbox.
  t3cloud keeps which threads exist and who owns them.
- **Many people, one deployment.** Each person has their own organization, their own E2B
  key and their own data key. Secrets are sealed with that key (AES-256-GCM), which is
  wrapped by `BERTH_MASTER_KEY`.
- **One contract.** The web UI, the `t3cloud` CLI, `t3cloud mcp` and the REST API at
  `/berth/v1` are the same operations ([catalog](docs/reference/operations.json),
  [OpenAPI](docs/reference/openapi.json)).

The decisions behind it are in [docs/decisions](docs/decisions).

The project was first called berth. The `BERTH_*` variables, the `/berth` paths and the
`@berth/*` packages keep that name, so existing deployments keep working.

## Deploy on Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/Afx8pR)

It creates t3cloud and Postgres, and asks for one thing: your email. When it is online, click
the **t3cloud** service in the Railway project and open the link at the top of the panel.
Create your account with that same email. Then the setup asks for your E2B key and your agent. To do it by hand, or to sign in with GitHub, follow [the guide](docs/railway.md). The Free plan can sleep and has a usage cap. E2B usage is billed separately.

## Run it locally

You need Bun 1.4.5, Docker (for Postgres) and an E2B API key.

```sh
bun run setup          # installs, writes .env with a new master key, starts Postgres
bun run dev            # http://localhost:8787
```

Sign in to set up your first environment. t3cloud creates `default` for you. It asks for an
E2B key only when one is missing. A closed deployment can supply `E2B_API_KEY` in advance.
The first build starts as soon as a key is available and prepares the E2B team's template
once. Connect Codex or Claude Code while it runs. Connect GitHub now or choose
**Skip for now** and add it later in **Credentials**.

When the build is ready, choose **Connect T3 Code**. Open Desktop and confirm the
t3cloud host, or open T3 Code in your browser. If Desktop doesn’t open, choose **Copy
pairing link** and paste it into the desktop app when adding a remote environment.
Start a thread in the `default` project. Pair each device once. Use **Settings →
T3 Code connections** to add another device.

You can resume setup at `/onboarding`. Choose **Configure environment** to add repositories,
a setup script, environment variables or secrets, and set network access. **Save and rebuild**
applies changes to new threads. Existing threads keep their sandboxes.

Use the pencil beside the environment name to rename it without rebuilding. The initial
environment stays protected from deletion, and `default` still resolves to it after renaming.
Choose **New environment** to create another environment on the same T3 Code connection.
New environments target 4 vCPUs, 8 GB RAM and 20 GB free disk, subject to team limits.
If limits are unavailable, t3cloud requests 10 GB of disk. Adjust **Sandbox size** before
building to control resource usage.

Without an E2B key, `BERTH_SANDBOX=local` runs sandboxes as processes on your machine, for
development only.

On a private server you control, you can opt into [personal provider accounts](docs/provider-sign-in.md)
with `BERTH_PERSONAL_PROVIDERS=1`. Install the official `codex` and `claude` CLIs on the
server, or build the Docker image with `--target personal`. Connect during setup or later in
**Credentials**. Deployments without personal sign-in accept manual API keys. Each thread still has its own sandbox.

### Connect GitHub

Set `BERTH_URL` to the origin you use in your browser before connecting. Use HTTPS outside
localhost. Open an environment and choose **Connect GitHub**. The deployment sets the
visibility of each new GitHub App registration with `BERTH_GITHUB_APP_VISIBILITY`.

- **`private` (default)** registers an app on your personal account. To register it on
  an organization instead, start from **Credentials → GitHub → Advanced**. A private
  app can only be installed on the account that owns it.
- **`public`** lets you choose the personal account or organization on GitHub at install
  time. Other GitHub users can also see the app's homepage URL and install the app.
  t3cloud lists only installations and repositories accessible to your GitHub user.
  Use **Add another GitHub account** inside the picker for more installations.

Changing this setting affects future registrations. Each t3cloud account keeps its existing
app until you disconnect it.
New E2B builds include GitHub CLI. Local development uses the `gh` on your PATH.

Install the app and authorize your GitHub account once. Choose which repositories the
app can access on GitHub. Every new thread can access all repositories shared by your
account and the app, even if the environment starts with no repositories. Selecting
repositories in t3cloud determines what gets cloned on **Save and rebuild**. Builds get
read-only access to the selected repositories.

New threads use your GitHub identity for pushes, PRs,
issues and Actions. Git commits use your login and GitHub noreply address. The app requests
write access to contents, pull requests, issues and Actions, plus read access to checks and
commit statuses. It does not request permission to edit workflow files. Your own permissions
and branch rules still apply. Use `gh` in the repository directory or pass `-R owner/repo`.

Use **Credentials → GitHub → Manage access on GitHub** to change repository permissions.
Use **Add from GitHub** inside an environment to pick repositories to clone.
Disconnecting forgets the app locally and attempts to revoke the user grant. Remove the app
on GitHub to end all access. Code in a thread can read your short-lived user token.
Only authorize repositories and setup scripts you trust.

A manual `GITHUB_TOKEN` remains available in **Credentials**. Connecting an app overrides
manual GitHub tokens for new builds and threads. The GitHub sign-in variables below only
configure signing in to t3cloud.

### Configuration

| Variable | |
| --- | --- |
| `DATABASE_URL` | Postgres |
| `BERTH_MASTER_KEY` | 32+ characters. Keep it: without it nothing stored can be read |
| `BERTH_URL` | The public URL T3 and browsers use |
| `BERTH_SIGNUP` | `closed` (default) or `open` |
| `BERTH_ALLOWED_EMAILS` | Comma-separated emails allowed to register on a closed deployment, including the first account. If empty, only the first registration is allowed. |
| `E2B_API_KEY` | The deployment's E2B key, used when sign-up is closed. With open sign-up each person sets their own |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Sign-in |
| `BERTH_GITHUB_APP_VISIBILITY` | `private` (default) or `public` for new GitHub App registrations |
| `BERTH_PASSWORD_LOGIN=1` | The addresses in `BERTH_ALLOWED_EMAILS` create an account with a password. Emails are not verified, so register yours as soon as the deployment is up. Needs closed sign-up |
| `BERTH_DEV_LOGIN=1` | Email and password sign-in, for development. t3cloud refuses to start with it unless `BERTH_URL` is localhost |

### Docker

```sh
docker build -t t3cloud .
docker run -p 8787:8787 --env-file .env t3cloud
```

## CLI and MCP

```sh
bun run t3cloud login --url https://t3cloud.example.com
bun run t3cloud environments create --name api --repositories '[{"url":"acme/api"}]'
bun run t3cloud builds logs <id> --follow
bun run t3cloud connections create        # a T3 pairing link
BERTH_API_KEY=... bun run t3cloud mcp      # t3cloud's tools over MCP on stdio
```

## Develop

[Effect HTTP](docs/decisions/0006-http-routing.md) serves the UI, REST API, auth and T3
gateway in one process. To add a REST operation, declare it in
[`operations.ts`](packages/contract/src/operations.ts), implement the use case and wire it in
[`handlers.ts`](apps/server/src/api/handlers.ts). Add an isolation test and run `bun run generate`.

For database changes, edit the [Drizzle schema](packages/db/src/schema.ts) and run
`bun run db:generate` from the repository root. Review the generated SQL in
[`packages/db/drizzle`](packages/db/drizzle) before starting the server. It applies pending
migrations at startup.

`bun run check` runs types, the no-comments rule, the generated references, the T3 pin and
inventory, and the tests. See [AGENTS.md](AGENTS.md).

## License

MIT. `t3/` is T3 Code's, under its MIT license. The agent skills in `.agents/skills` come
from [emilkowalski/skills](https://github.com/emilkowalski/skills) and
[jakubkrehel/make-interfaces-feel-better](https://github.com/jakubkrehel/make-interfaces-feel-better),
under their MIT licenses, kept in that folder. [`skills-lock.json`](skills-lock.json) maps each skill to its source.
