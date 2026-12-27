# t3cloud on Railway

The [deploy button](../README.md#deploy-on-railway) creates a `t3cloud` service and a
Postgres database. Keep one replica of the service.

Back up `T3CLOUD_MASTER_KEY` from the service’s variables, separately from Postgres. A
restored database needs its original key.

## People and passwords

`T3CLOUD_ALLOWED_EMAILS` lists who can register, separated by commas. Register right after
you add an address because t3cloud doesn’t verify it.

To reset a password, use the [Railway CLI](https://docs.railway.com/cli/installation):

```sh
railway link
railway ssh --service t3cloud -- bun apps/server/src/auth/reset-password.ts YOUR-EMAIL
```

It prints a new password. It also ends that person’s sessions and removes their API keys
and T3 Code connections. Restart the service to close connections that are open.

## Sign in with GitHub instead

[Register a GitHub OAuth App](https://github.com/settings/applications/new) for signing in to
t3cloud. Replace `YOUR-DOMAIN` with your t3cloud host.

| GitHub field | Value |
| --- | --- |
| Application name | t3cloud |
| Homepage URL | `https://YOUR-DOMAIN` |
| Authorization callback URL | `https://YOUR-DOMAIN/t3cloud/auth/callback/github` |

Generate a client secret. In Railway, open **t3cloud → Variables** and set these values together.

| Variable | Value |
| --- | --- |
| `T3CLOUD_SIGNUP` | `closed` |
| `T3CLOUD_ALLOWED_EMAILS` | The verified email GitHub returns for your account |
| `GITHUB_CLIENT_ID` | The OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | The OAuth App client secret |

Remove `T3CLOUD_PASSWORD_LOGIN` to turn off passwords, then apply the changes. The OAuth App
signs you in to t3cloud. Repository access uses a separate, optional GitHub App connected
during onboarding.

## Optional: one GitHub App for everyone

By default each person registers their own GitHub App for repository access during onboarding.
To share one app across the deployment, [register a GitHub App](https://github.com/settings/apps/new)
yourself, the same way as the OAuth App.

| GitHub field | Value |
| --- | --- |
| Homepage URL | `https://t3cloud.dev`. Anyone can see it, so don’t use your own domain |
| Callback URL | `https://YOUR-DOMAIN/github` |
| Expire user authorization tokens | On |
| Setup URL | `https://YOUR-DOMAIN/github`, with **Redirect on update** on |
| Webhook | Off |
| Repository permissions | Contents, Pull requests, Issues, Actions and Workflows: read and write. Checks and Commit statuses: read |
| Organization permissions | Members: read |
| Where can this GitHub App be installed? | Any account, so that everyone can install it |

Generate a client secret and a private key, then set these variables on the `t3cloud` service.

| Variable | Value |
| --- | --- |
| `T3CLOUD_GITHUB_APP_CLIENT_ID` | The GitHub App client ID |
| `T3CLOUD_GITHUB_APP_CLIENT_SECRET` | The GitHub App client secret |
| `T3CLOUD_GITHUB_APP_PRIVATE_KEY` | The private key PEM; `\n` escapes are accepted |
| `T3CLOUD_GITHUB_APP_VISIBILITY` | Leave unset when the app installs on any account. Set to `private` if it installs only on its owner’s account |

Each person still authorizes their own GitHub account and installs the app on their own
repositories. t3cloud stores each user’s connection and tokens. The app’s secret and key stay in Railway.

## Update

Back up Postgres. In Railway, select the `t3cloud` service, press **Cmd+K** or **Ctrl+K**
and choose **Deploy Latest Commit**. The update restarts the server and drops open T3 Code
connections for a moment. Agents keep working in their sandboxes meanwhile.

`railway.json` gives the old server 120 seconds to finish the threads it is starting. A thread
that still can't start is removed after ten minutes, and you send its message again.

## Deploy a fork

1. Create a Railway project from your fork and add a Postgres database.
2. Generate a domain for the service on port `8787`.
3. Set these variables and deploy.

| Variable | Value |
| --- | --- |
| `PORT` | `8787` |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `T3CLOUD_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}` |
| `T3CLOUD_MASTER_KEY` | The output of `openssl rand -base64 32` |
| `T3CLOUD_ALLOWED_EMAILS` | Your email |
| `T3CLOUD_PASSWORD_LOGIN` | `1` |
| `T3CLOUD_SIGNUP` | `closed` |
| `T3CLOUD_PERSONAL_PROVIDERS` | `1` |

## Free plan limits

The [Railway Free plan](https://docs.railway.com/pricing/free-plan) can run both services.
They share a monthly usage allowance. Idle services may sleep, and exhausting the allowance
stops the deployment. Check the plan after the initial trial. Use an always-on plan if
unattended work needs continuous availability.

Your [sandbox provider](sandbox-providers.md) and your agent subscriptions or API charges are
separate. Builds and active thread sandboxes consume the sandbox provider’s credit.
