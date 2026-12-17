# berth v2 design

Status: proposal, not implemented. The code on `main` is v1. It is safe only for one person
on their own machine (see [Security](05-security.md#what-is-wrong-with-v1)).

berth gives anyone with T3 Code cloud environments in the style of Claude Code and Devin:
each chat runs in its own ephemeral sandbox, built from an environment the user defines
(repositories, setup script, variables, secrets, network rules, agent providers). Sandboxes
sleep when idle, wake on demand and keep their disk. v2 makes berth safe to offer to other
people: multi-tenant, with nothing executing on the server, and with one contract behind the
web UI, the CLI, the REST API and the MCP server.

## Read in this order

1. [Product](01-product.md): concepts, who does what, screens and flows.
2. [Architecture](02-architecture.md): planes, components, connections, sandbox lifecycle.
3. [T3 gateway](03-t3-gateway.md): how berth speaks T3 Code's protocol without running T3.
4. [Data model](04-data-model.md): tables and what berth never stores.
5. [Security](05-security.md): tenancy, secrets, tokens, threats.
6. [Stack and repository](06-stack.md): packages, the shared contract, UI, CLI, API, MCP,
   and the rules that keep the repository friendly to agents.
7. [Plan](07-plan.md): phases, risks to retire first, open questions.

## Decisions

| #   | Decision                                                                                                   | Status   |
| --- | ---------------------------------------------------------------------------------------------------------- | -------- |
| D1  | The server never runs T3 Code and never executes user code. Code runs only in sandboxes.                   | Decided  |
| D2  | One berth environment is one T3 environment, with its own pairing link and its own hostname.               | Decided  |
| D3  | An environment has zero or more repositories. Each repository is a T3 project; with none, one.             | Proposed |
| D4  | No chat history on the server: only a minimal index of chats. History lives in the sandbox.                | Decided  |
| D5  | Unknown or unclassified T3 methods are refused (deny by default).                                          | Decided  |
| D6  | Organization is the tenant (Better Auth organizations), one Postgres database, a key per tenant.           | Decided  |
| D7  | Agent providers are configured per environment.                                                            | Decided  |
| D8  | One contract (Effect Schema + Effect HttpApi) drives the REST API, the CLI, the MCP server and the web UI. | Proposed |
| D9  | Bring your own E2B key first; berth-managed sandboxes and billing later.                                   | Proposed |
| D10 | One deployable (a Docker image) that a person can self-host.                                               | Decided  |

"Decided" means the owner agreed in discussion. "Proposed" means this document recommends it
and it waits for agreement.

## Facts this design rests on

Each was checked against T3 Code at the pin in `T3_PIN` or against the vendor's docs. If one
stops being true, revisit the sections that cite it.

- The T3 client identifies a remote environment by its origin. `environmentEndpointUrl` in
  `packages/client-runtime/src/environment/endpoint.ts` replaces the URL's path, so
  `https://host/e/<id>` and `https://host` are the same environment. Hence D2's hostname.
- Every T3 server answers `GET /.well-known/t3/environment` with an `environmentId`, a label
  and its server version. The client refuses to reuse saved credentials when the id changes.
- The T3 client keeps a per-environment cache in IndexedDB
  (`apps/web/src/connection/storage.ts`). Whether it shows a chat's messages from that cache
  while the sandbox wakes is not verified.
- T3 has a hosted web app at `https://app.t3.codes` that pairs with remote environments
  (`apps/web/src/hostedPairing.ts`), next to the desktop and mobile apps. If those apps can
  reach a berth host (open questions Q1 and Q3), berth does not need to serve T3's UI. If
  not, berth serves T3's pinned web build as static files, which executes nothing on the
  server.
- The sidebar shows each chat from a thread shell (`OrchestrationV2ThreadShell` in
  `packages/contracts/src/orchestrationV2.ts`). It requires a title and holds a summary of
  the latest visible message, which is chat content (see [Data model](04-data-model.md)).
- T3's protocol at the pin has 279 RPC methods (`routing/methods.json`): 63 keyed by thread,
  56 by project, 29 by path, 131 with no key.
- E2B keeps paused sandboxes until they are killed, unless a retention is set, and does not
  bill them while paused (docs.e2b.dev, sandbox lifetime FAQ).
