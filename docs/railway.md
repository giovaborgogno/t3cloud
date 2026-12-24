# Deploy a private t3cloud on Railway

The [deploy button](../README.md#deploy-on-railway) uses the [Railway template](../.railway/template.ts).
It creates a `t3cloud` service with password sign-in and closed registration.

For manual deployment, use the [Railway CLI](https://docs.railway.com/cli/installation)
and Bun from the repository root. The [CLI configuration](../.railway/railway.ts)
creates a service named `berth` and a Postgres database. Keep one replica and one
deployment per database. The Railway domain serves HTTPS and T3 Code WebSockets.

## 1. Create an empty project

For a private deployment, change `BERTH_SIGNUP` from `open` to `closed` in
[the CLI configuration](../.railway/railway.ts) before applying it. Open sign-up
ignores the email list. The server refuses to start with open sign-up and
`BERTH_PASSWORD_LOGIN=1`.

If you use a fork, update the `github(...)` source to point to it. Railway’s GitHub
App needs access to that repository.

Use a new project so the [infrastructure plan](https://docs.railway.com/infrastructure-as-code)
only manages t3cloud resources. Check the selected workspace and plan before applying.

```sh
bun install --frozen-lockfile
railway login
railway init --name berth
railway config plan
railway config apply
railway domain --service berth --port 8787
```

Save the generated domain. Back up `BERTH_MASTER_KEY` separately from Postgres.
Restoring an existing database requires its original key.

## 2. Choose how to sign in

The short way is a password. Set these on the `berth` service, then go to step 3.

| Variable | Value |
| --- | --- |
| `BERTH_ALLOWED_EMAILS` | Your email, plus anyone else you want to let in, separated by commas |
| `BERTH_PASSWORD_LOGIN` | `1` |
| `BERTH_SIGNUP` | `closed` |

Once the site is up, choose **Create one** and register right away. t3cloud
doesn’t verify email addresses. To reset a password, run
`railway ssh --service berth -- bun apps/server/src/auth/reset-password.ts YOUR-EMAIL`.
This prints a new password and signs that account out everywhere.

### Sign in with GitHub instead

[Register a GitHub OAuth App](https://github.com/settings/applications/new) for signing in to
t3cloud. Replace `YOUR-DOMAIN` with the host from the previous step.

| GitHub field | Value |
| --- | --- |
| Application name | t3cloud |
| Homepage URL | `https://YOUR-DOMAIN` |
| Authorization callback URL | `https://YOUR-DOMAIN/berth/auth/callback/github` |

Generate a client secret. In Railway, open **berth → Variables** and set these values together.

| Variable | Value |
| --- | --- |
| `BERTH_SIGNUP` | `closed` |
| `BERTH_ALLOWED_EMAILS` | The verified email GitHub returns for your account |
| `GITHUB_CLIENT_ID` | The OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | The OAuth App client secret |

Apply the staged variable changes. Keep `BERTH_DEV_LOGIN` off. An explicit allowlist applies
to the first registration too. Without one, the first visitor to register can claim the
initial account. The OAuth App signs you in to t3cloud. Repository access uses a separate,
optional GitHub App connected during onboarding.

### Optional: one GitHub App for everyone

By default each person registers their own GitHub App for repository access during onboarding.
To share one app across the deployment, [register a GitHub App](https://github.com/settings/apps/new)
yourself, the same way as the OAuth App.

| GitHub field | Value |
| --- | --- |
| Homepage URL | `https://YOUR-DOMAIN` |
| Callback URL | `https://YOUR-DOMAIN/github` |
| Expire user authorization tokens | On |
| Setup URL | `https://YOUR-DOMAIN/github`, with **Redirect on update** on |
| Webhook | Off |
| Repository permissions | Contents, Pull requests, Issues and Actions: read and write. Checks and Commit statuses: read |
| Where can this GitHub App be installed? | Any account, so that everyone can install it |

Generate a client secret and a private key, then set these variables on the `berth` service.

| Variable | Value |
| --- | --- |
| `BERTH_GITHUB_APP_CLIENT_ID` | The GitHub App client ID |
| `BERTH_GITHUB_APP_CLIENT_SECRET` | The GitHub App client secret |
| `BERTH_GITHUB_APP_PRIVATE_KEY` | The private key PEM; `\n` escapes are accepted |
| `BERTH_GITHUB_APP_VISIBILITY` | `public` when the app installs on any account |

Each person still authorizes their own GitHub account and installs the app on their own
repositories. t3cloud stores each user’s connection and tokens. The app’s secret and key stay in Railway.

## 3. Upload this checkout

```sh
railway up --service berth
curl -fsS https://YOUR-DOMAIN/healthz
```

[`railway up`](https://docs.railway.com/cli/up) uploads local files, including uncommitted
changes. Check the upload contents before running it. The ignore files exclude local
environment files and the upstream T3 checkout. Set secrets in Railway.

Open the HTTPS URL, sign in and [connect T3 Code](../README.md#connect-t3-code).
Start a thread on **t3cloud** in T3 Code and send a test message. The provider CLIs
run on the server for account sign-in and renewal. Each thread runs in its own E2B
sandbox.

The service also deploys pushes to `main` from the configured GitHub repository.
Review `railway config plan` before reapplying it, including any changes to sign-in
variables. Back up Postgres before upgrades. A restart drops existing WebSocket connections.

## Free plan limits

The [Railway Free plan](https://docs.railway.com/pricing/free-plan) can run both services.
They share a monthly usage allowance. Idle services may sleep, and exhausting the allowance
stops the deployment. Check the plan after the initial trial. Use an always-on plan if
unattended work needs continuous availability.

[E2B usage](https://e2b.dev/pricing) and provider subscriptions or API charges are separate.
The E2B Hobby credit is a one-time grant. Builds and active thread sandboxes consume it.
