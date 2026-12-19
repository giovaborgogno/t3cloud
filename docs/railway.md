# Deploy a private Berth on Railway

Use the [Railway CLI](https://docs.railway.com/cli/installation) and Bun from the root of
this checkout. The [Railway configuration](../.railway/railway.ts) creates one Berth service
and Postgres. Berth uses the Railway domain for HTTPS and T3 WebSockets. Keep one replica
and one Berth deployment per database.

## 1. Create an empty project

Use a new project so the [infrastructure plan](https://docs.railway.com/infrastructure-as-code)
only manages Berth resources. Check the selected workspace and plan before applying.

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

## 2. Restrict sign-in to your GitHub account

[Register a GitHub OAuth App](https://github.com/settings/applications/new) for signing in to
Berth. Replace `YOUR-DOMAIN` with the host from the previous step.

| GitHub field | Value |
| --- | --- |
| Application name | Berth |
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
initial account. The OAuth App signs you in to Berth. Repository access uses a separate,
optional GitHub App connected during onboarding.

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
