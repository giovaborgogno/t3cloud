# Personal provider accounts experiment

Connect a provider once per user and organization. Create threads from your existing T3
Code connection. Each thread gets a separate sandbox from the environment's ready build.
Signing in creates no thread, changes no projects and requires no new pairing link.

## Run on a private cloud host

Build one image with the official CLI binaries. The server runs the login and
renewal processes on demand. It keeps no agent process running between sign-ins
or renewals. T3 Code can disconnect and the laptop can go offline once a thread
has started. t3cloud, Postgres and the sandbox provider must stay reachable.

```sh
docker build --target personal -t t3cloud:personal .
docker run -d --restart unless-stopped --name t3cloud -p 127.0.0.1:8787:8787 \
  --env-file .env -e BERTH_PERSONAL_PROVIDERS=1 -e BERTH_SIGNUP=closed t3cloud:personal
```

Set `BERTH_URL` to the public HTTPS origin served by the host's reverse proxy.
Use a persistent Postgres database reachable from the container, a stable
`BERTH_MASTER_KEY`, the deployment's E2B key and your chosen t3cloud sign-in
method. Keep a backup of the master key separate from the database. Losing it
makes saved accounts unreadable. The image contains no user credentials.
The regular Docker target omits the login binaries.

## Try it privately

1. Set `BERTH_PERSONAL_PROVIDERS=1` on the server. This experiment defaults to off.
   It also works with open signup: each person connects their own accounts in their own
   organization, and the sign-in CLIs run on the hub. Only use trusted environments,
   templates and code.
   Outside Docker, install the official Codex and Claude Code CLIs on the server's PATH.
   Connecting an account does not provision an E2B sandbox. Threads still use E2B.
2. Choose an agent during first setup or open **Credentials → Personal accounts**.
   For **Codex**, choose **Copy code**, then **Continue to ChatGPT** and paste the
   code there. You may need to enable device sign-in in ChatGPT security settings.
   For **Claude Code**, choose **Continue to Claude**. Return to t3cloud, paste the
   one-time code and choose **Verify**. Keep codes private. Rejected codes show a
   retry action and verification times out after 30 seconds. Closing the dialog
   cancels a pending login.
3. Start two threads in T3 Code in a ready environment with the providers enabled.
   Choose a model available to your account. A prompt uses your provider plan.
   Existing threads keep their original setup.
4. Manage accounts from **Credentials → Personal accounts**. **Disconnect** stops automatic use in future threads and stops renewal.
   Existing sandboxes may retain access. Delete those sandboxes or revoke the
   credential at the provider to end access. Disabling the flag alone leaves stored
   accounts intact.

## Credential handling

The server requires a signed-in user. API keys cannot manage personal connections.
Each sign-in starts the official CLI on the t3cloud server with a fresh temporary home,
a private working directory and an explicit environment. The CLI runs as the server user.
There is no OS isolation from the host. Only install trusted binaries on the server.
t3cloud removes the temporary home on normal completion, failure, timeout or cancellation.
The UI receives a provider link, a temporary device code when applicable and status
updates. Sign-in expires after eight minutes.

- Claude Code runs `claude auth login` in a pseudoterminal. t3cloud encrypts the resulting
  login with the organization's key, scoped to the user and provider. The refresh token
  stays on the server, which renews the login with the same CLI. Each new eligible thread
  gets the access token in `~/.claude/.credentials.json`, and a fresh one before it expires.
  A login you make inside a sandbox with `/login` is left alone.
- Threads can use your [claude.ai connectors](https://code.claude.com/docs/en/mcp#use-mcp-servers-from-claude-ai).
  To turn them off in an environment, add the variable `ENABLE_CLAUDEAI_MCP_SERVERS=false`.
- Accounts connected before this used `claude setup-token`. They keep working without
  connectors. Disconnect and sign in again to replace them.
- For new connections, t3cloud encrypts the Codex CLI auth file, including the refresh
  token, in the same vault. Only the server CLI receives a temporary copy for renewal.
  t3cloud reseals rotated credentials before issuing access. Accounts created with the
  earlier sandbox-based experiment still renew in their original sandbox until
  disconnected. One server process serializes renewal for each account and caches
  the access token in memory. A thread receives the access
  token and account metadata in a local file. A launcher passes these to the
  [Codex app-server](https://developers.openai.com/codex/app-server) as external
  credentials. It reads the latest file on refresh requests. The server checks expiry
  on launch, wake and periodic keep-alive. An early rejection can still require
  reconnecting. This experiment assumes a single server process.

Personal credentials apply only to new threads with the provider enabled in both the
ready build and the current environment. They take precedence over manual provider keys.
Code in an eligible thread can read its credentials. The build never receives personal
accounts. Manual credentials remain separate and can still reach builds and threads.

This experiment is for evaluating your own infrastructure. Review
[Anthropic's credential restrictions](https://code.claude.com/docs/en/legal-and-compliance)
before deployment. Hosting the unmodified CLI and collecting users' subscription tokens
are different cases. Do not offer the token-storage experiment as a hosted login service.

## Provider discovery in T3 Code

Each project inherits the providers enabled in its t3cloud environment. The gateway
uses the latest ready build per environment and adds the signed-in user's model
catalog. It sends updates over the existing T3 configuration subscription.
A Codex login saves the model names and IDs returned by `model/list`. Older
connections without a catalog can populate it on first use. When a thread starts
or wakes, t3cloud sets the Codex binary path explicitly inside that thread's T3
server and refreshes actual provider status. This avoids relying on the order
of the login shell's PATH. A project opened before the first thread does not
need to wake other sandboxes to fill the picker.

## Verification

With the development database running, use
`bun test apps/server/test/personal-providers.test.ts`.
These tests run the pinned T3 server against simulated provider CLIs in local sandboxes.
They exercise two users, simultaneous launches, renewal, sleep and wake, disconnection
and provider discovery through T3 Code.

With both official CLIs on PATH, use
`BERTH_LIVE_PROVIDER_AUTH=1 bun test apps/server/test/provider-auth.live.test.ts`.
This contacts both providers, requests real challenges and cancels them. It uses a
temporary home and performs no inference. The Claude terminal uses Bun’s built-in PTY.
Full account authorization, real renewal and inference need a separate test with
an account you control.
