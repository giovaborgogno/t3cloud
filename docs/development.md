# Architecture and development

[Effect HTTP](decisions/0006-http-routing.md) serves the web app and REST API in the
same process as authentication and the T3 Code gateway. The gateway speaks the
T3 Code protocol directly. Each sandbox runs its own T3 server.

```mermaid
flowchart LR
    Apps["T3 Code apps"] --> Gateway["t3cloud gateway"]
    Gateway --> DB[("Postgres")]
    Gateway --> A["Sandbox A · Thread A"]
    Gateway --> B["Sandbox B · Thread B"]
```

The pinned T3 Code version has [283 RPC methods](../apps/server/src/gateway/inventory.json)
and [72 HTTP routes](../apps/server/src/gateway/http-routes.json). Each has a gateway
policy. The gateway handles some requests itself. It checks thread ownership before
forwarding requests to a sandbox. New methods and routes are denied by default.

Linked machines call `/mcp`. The [link server](../apps/server/src/gateway/link/server.ts)
answers the tools it lists and refuses the rest. It passes calls about one thread to
that thread’s sandbox.

Every sandbox goes through [one gate](decisions/0008-one-gate-for-sandbox-providers.md).
E2B has its own adapter, and the other providers share
[a bridge to an SDK](decisions/0009-sandbox-sdk-as-a-dependency.md).
Where a provider blocks public traffic to sandboxes, t3cloud adds the token it asks for.

For [shared model keys](environments.md#model-api-keys), the server can
[relay requests](decisions/0022-relay-model-api-keys.md) at
`/t3cloud/models/<provider>`. It checks the sandbox token and adds the
organization’s key before forwarding an allowed request.

Postgres stores thread metadata and an encrypted [copy of each saved
conversation](decisions/0020-keep-conversations-on-the-server.md). The
gateway can serve that copy while the sandbox sleeps. Each user has a
personal organization with its own data key. t3cloud encrypts secrets and
conversations with AES-256-GCM and wraps each organization’s key using a key
derived from `T3CLOUD_MASTER_KEY`.

See the [design decisions](decisions) for background.

## CLI and MCP

Run the CLI from the repository root after installing dependencies with `bun install`.
Replace the example URL and repository with your own. Enter the login code from your
terminal in the browser.

```sh
export T3CLOUD_URL=https://t3cloud.example.com
bun run t3cloud login
bun run t3cloud environments create api --repositories '[{"url":"acme/api"}]'
bun run t3cloud builds logs BUILD_ID --follow
bun run t3cloud connections create
```

Replace `BUILD_ID` with `build.id` from the new environment. The last command
prints a one-time T3 Code pairing link. Run `bun run t3cloud help` for all commands.
A command’s `--url` overrides `T3CLOUD_URL`, which takes precedence over the saved login URL.

The server is also an MCP server, at `/t3cloud/mcp`. Add it to the agent on your machine:

```sh
claude mcp add --transport http t3cloud https://t3cloud.example.com/t3cloud/mcp
codex mcp add t3cloud --url https://t3cloud.example.com/t3cloud/mcp
```

The agent signs in through your browser and can then manage your environments and threads.
Clients without browser sign-in can send a key from **Settings → API keys** as a bearer
token. Delete the agent’s key there to disconnect it.

The UI and CLI use the [REST API](reference/openapi.json) at `/t3cloud/v1`.
The [operation catalog](reference/operations.json) lists which operations are
available over MCP.

## Contributing

Start with the [local setup](../CONTRIBUTING.md#set-up) and [project rules](../AGENTS.md).

For a new REST operation, declare it in [operations.ts](../packages/contract/src/operations.ts).
Implement it in [usecases.ts](../apps/server/src/core/usecases.ts) and register it in
[handlers.ts](../apps/server/src/api/handlers.ts). Extend the
[isolation tests](../apps/server/test/isolation.test.ts) and run `bun run generate`.

For a sandbox provider, declare it in
[sandbox-providers.ts](../packages/contract/src/sandbox-providers.ts), write its definition
in [sandbox/sdk](../apps/server/src/sandbox/sdk) and add it to
[providers.ts](../apps/server/src/sandbox/providers.ts). To try one on its real service, set
its variables and run this from `apps/server`. It spends that account's credit and removes what it makes.

```sh
T3CLOUD_LIVE_SANDBOX=daytona T3CLOUD_LIVE_SIZE=2,4,10 bun test test/sandbox.live.test.ts
T3CLOUD_LIVE_SANDBOX=instabox T3CLOUD_LIVE_SYSTEM=t3os T3CLOUD_LIVE_SIZE=4,8,20 bun test test/sandbox.live.test.ts
```

When it passes, set `tested: true`.

For database changes, edit the [Drizzle schema](../packages/db/src/schema.ts) and run
`bun run db:generate` from the repository root. Review the [generated SQL](../packages/db/drizzle)
before restarting the server. It applies pending migrations at startup.

Run `bun run check` before pushing. It checks types and the no-comments rule,
verifies the generated references and T3 pin and inventory, builds the web app
and runs the tests. Use `bun run check --without-tests` to skip the tests.

To run just the tests, start Postgres with `bun run db:up` and run `bun run test`
from the repository root. Bun runs four files at a time, starting with the slowest
according to [the recorded timings](../apps/server/test/timings.json).
