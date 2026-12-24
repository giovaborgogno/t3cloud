# Deploy a private t3cloud on Railway

Use the [Railway CLI](https://docs.railway.com/cli/installation) and Bun from the root of
this checkout. The [Railway configuration](../.railway/railway.ts) creates one service,
named `berth`, and Postgres. The [deploy button](../README.md#deploy-on-railway) does all of this for you, from
[the same service](../.railway/template.ts) with password sign-in already on. t3cloud uses the Railway domain for HTTPS and T3 WebSockets. Keep one replica
and one t3cloud deployment per database.

## 1. Create an empty project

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

Save the generated domain. The service has no source yet. The first upload happens after you
configure sign-in. The project generates a master key once. Back up `BERTH_MASTER_KEY` privately
and separately from Postgres. Restoring an existing database requires its original key.

## 2. Choose how to sign in

The short way is a password. Set these on the `berth` service, then go to step 3.

| Variable | Value |
| --- | --- |
| `BERTH_ALLOWED_EMAILS` | Your email, plus anyone else you want to let in, separated by commas |
| `BERTH_PASSWORD_LOGIN` | `1` |
| `BERTH_SIGNUP` | `closed` |

Open the site and choose **Create one** to register. t3cloud sends no email, so it can't check
who owns an address: register yours as soon as the deployment is up. If you forget the
password, `railway ssh --service berth -- bun apps/server/src/auth/reset-password.ts YOUR-EMAIL`
prints a new one and signs that account out everywhere.

### Sign in with GitHub instead

[Register a GitHub OAuth App](https://github.com/settings/applications/new) for signing in to
t3cloud. Replace `YOUR-DOMAIN` with the host from the previous step.

| GitHub field | Value |
| --- | --- |
| Application name | t3cloud |
| Homepage URL | `https://YOUR-DOMAIN` |
| Authorization callback URL | `https://YOUR-DOMAIN/berth/auth/callback/github` |

Generate a client secret. In Railway, open **berth → Variables** and set all three values
together before deploying.

| Variable | Value |
| --- | --- |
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
repositories. t3cloud stores only their tokens; the app's secret and key stay in Railway.

## 3. Upload this checkout

```sh
railway up --service berth
curl -fsS https://YOUR-DOMAIN/healthz
```

[`railway up`](https://docs.railway.com/cli/up) uploads local files, including uncommitted
changes. Check the upload contents before running it. The ignore files exclude local
environment files and the upstream T3 checkout. Set secrets in Railway.

Open the HTTPS URL, sign in, enter your E2B key, connect Codex or Claude Code, then pair T3
Code. Send a test message in the default project. The CLI binaries run on the hub for
account sign-in and renewal. Each thread runs in its own E2B sandbox.

The service builds from `main` of the repository named in the Railway configuration, so every
push to `main` deploys. Railway's GitHub App needs access to that repository; a fork changes the
`github(...)` source first. `railway up --service berth` still uploads a local checkout. Review
`railway config plan` and apply only when the infrastructure changes. Back up Postgres before
upgrades. A restart drops existing WebSocket connections.

## Free plan limits

The [Railway Free plan](https://docs.railway.com/pricing/free-plan) can run both services.
They share a monthly usage allowance. Idle services may sleep, and exhausting the allowance
stops the deployment. Check the plan after the initial trial. Use an always-on plan if
unattended work needs continuous availability.

[E2B usage](https://e2b.dev/pricing) and provider subscriptions or API charges are separate.
The E2B Hobby credit is a one-time grant. Builds and active thread sandboxes consume it.
