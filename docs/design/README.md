# berth v2 design

Status: proposal, not implemented. The code on `main` is v1. It is safe only for one person
on their own machine (see [Security](05-security.md#what-is-wrong-with-v1)).

berth gives anyone with T3 Code cloud environments in the style of Claude Code and Devin:
each thread runs in its own ephemeral sandbox, built from an environment the user defines
(repositories, setup script, variables, secrets, network rules, agent providers). Sandboxes
sleep when idle, wake on demand and keep their disk. v2 makes berth safe to offer to other
people: multi-tenant, with nothing executing on the server, and with one contract behind the
web UI, the CLI, the REST API and the MCP server.

## Keep it simple

The first rule of this design, above every other. It means doing what is needed well, not
doing less than is needed:

- Build what someone needs now. Nothing nobody asked for, and nothing for a later that may
  not come: no teams, invitations or roles while every organization has one person.
- Keep the UX simple. Show people what they care about (their environments, their threads,
  whether things work) and hide the machinery (builds, sandboxes, organizations) until it
  matters to them.
- Prefer one way to do a thing over options. A default beats a setting.
- If two designs work, choose the one with fewer moving parts.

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
| D2  | berth serves T3 Code on one host for the whole deployment. Each person pairs once per device; environments appear as T3 projects. | Decided |
| D3  | An environment has zero or more repositories. Each repository is a T3 project labeled with its environment; with none, one project. | Proposed |
| D4  | No thread history on the server: only a minimal index of threads. History lives in the sandbox.                | Decided  |
| D5  | Unknown or unclassified T3 methods are refused (deny by default).                                          | Decided  |
| D6  | Organization is the tenant (Better Auth organizations), one Postgres database, a key per tenant. Everyone gets a personal organization; teams are optional and hidden until used. | Decided  |
| D7  | Agent providers are configured per environment (phase 0 checks T3 follows per-folder provider answers on one host). | Decided |
| D8  | One [operation contract](../decisions/0002-own-operation-layer.md) defines the REST API. The web UI, the CLI and the MCP server are clients of that API through one SDK. | Decided  |
| D9  | Bring your own E2B key first; berth-managed sandboxes and billing later.                                   | Proposed |
| D10 | One [server process](../decisions/0006-http-routing.md) in a self-hostable Docker image.                                               | Decided  |
| D11 | Sign in with Google or GitHub.                                                                             | Decided  |
| D12 | "Thread", T3's and the industry's word, everywhere: docs, API, CLI, UI and tables.                         | Decided  |

"Decided" means the owner agreed in discussion. "Proposed" means this document recommends it
and it waits for agreement.

## Facts this design rests on

Each was checked against T3 Code at the pin in `T3_PIN` or against the vendor's docs. If one
stops being true, revisit the sections that cite it.

- The T3 client identifies a remote environment by its origin. `environmentEndpointUrl` in
  `packages/client-runtime/src/environment/endpoint.ts` replaces the URL's path, so
  `https://host/e/<id>` and `https://host` are the same environment, and a host is the
  unit of identity.
- Every T3 server answers `GET /.well-known/t3/environment` with an `environmentId`, a label
  and its server version. The client refuses to reuse saved credentials when the id changes.
- The T3 client keeps a per-environment cache in IndexedDB
  (`apps/web/src/connection/storage.ts`). Whether it shows a thread's messages from that cache
  while the sandbox wakes is not verified.
- T3 has a hosted web app at `https://app.t3.codes` that pairs with remote environments
  (`apps/web/src/hostedPairing.ts`), next to the desktop and mobile apps. If those apps can
  reach a berth host (open questions Q1 and Q3), berth does not need to serve T3's UI. If
  not, berth serves T3's pinned web build as static files, which executes nothing on the
  server.
- The sidebar shows each thread from a thread shell (`OrchestrationV2ThreadShell` in
  `packages/contracts/src/orchestrationV2.ts`). Besides the title, the fields that carry
  thread content (the latest visible message, errors, goal, tags, handoff) are optional or
  `NullOr`; the latest visible message is `NullOr`, and the web client itself builds shells
  with it set to `null` for drafts. The title is generated by the provider in the sandbox
  after the first message (`generateThreadTitle`), and changed by `thread.metadata.update`
  (rename) and title regeneration; the client learns of both through
  `thread.metadata-updated`.
- The client fetches `/.well-known/t3/environment` without credentials
  (`fetchRemoteEnvironmentDescriptor`) and keys each saved connection by the `environmentId`
  it returns. So a host can only carry one identity: whoever calls, one host is one T3
  environment.
- Provider settings and server config carry no project or thread (`server.getConfig`,
  `subscribeServerConfig`, `server.getSettings`, `server.updateSettings`, `provider.*`), so
  they apply to the whole environment. Provider snapshots are also taken per folder:
  `server.refreshProviders` and `server.getProviderRuntimeModeLimits` carry a path, and the
  model picker calls `refreshProviders` (`ProviderModelPicker.tsx`).
- T3 handles a project whose root is not a git repository: in place of the git actions it
  offers "Initialize Git" (`isRepo` in `apps/web/src/components/GitActionsControl.tsx`).
- T3's protocol at the pin has 279 RPC methods (`routing/methods.json`): 63 keyed by thread,
  56 by project, 29 by path, 131 with no key.
- The E2B SDK at berth's pin has `allowPublicTraffic`, `trafficAccessToken` and
  `exposeLocalhostPorts` (`node_modules/e2b/dist/index.d.ts`), so a sandbox's ports can be
  closed to everyone without the traffic token.
- `@t3tools/contracts` is a private package; T3 Code is MIT licensed, so berth can vendor it.
- E2B keeps paused sandboxes until they are killed, unless a retention is set, and does not
  bill them while paused (docs.e2b.dev, sandbox lifetime FAQ).
