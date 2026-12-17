# T3 gateway

The gateway makes each berth environment look like a T3 Code server, without running one.
It speaks T3's protocol using T3's own contracts (`@t3tools/contracts`, Effect Schema, from
the commit in `T3_PIN`), answers what it can from Postgres, forwards a thread's calls to that
thread's sandbox, and refuses everything else.

## Hostnames and identity

- Each environment gets a hostname: `<environment-slug>.<berth-domain>`, for example
  `acme-api-7f3k.berth.example`. A path prefix does not work: the T3 client rewrites the
  path of every URL it builds (`environmentEndpointUrl`).
- `GET /.well-known/t3/environment` returns the environment's id (stable for its life), its
  name as the label, and the pinned T3 version as the server version.
- Renaming an environment changes the label, not the hostname or the id. Deleting it ends
  every connection to it.

### Alternative under review: one host per organization (Q13)

The owner asked whether one URL could serve everything: each person pairs once, has a
default environment, and every other environment shows up as a project. What T3 allows:

- **The unit is the host, not the person.** The descriptor is fetched without credentials,
  so a host has one `environmentId` for every caller. "One URL per user" therefore means one
  hostname per user. The useful version is one hostname per organization
  (`acme.berth.example`), or a single hostname when a self-hosted berth has one
  organization. Each member's bearer still decides what they see.
- **What it buys:**
  - Pairing happens once per device, not once per environment.
  - A new environment appears in T3 Code as a new project with no new link.
  - A self-hosted berth with one organization needs one hostname. It needs no wildcard DNS
    or certificate, so it fits a PaaS such as Render (v1 has a `render.yaml`).
- **What it costs:**
  - **Providers per environment (D7) get harder.**
    - Provider settings (enabled providers, their options, environment variables) are
      host-wide in T3, so with one host they are per member or per organization.
    - T3 does take provider snapshots per folder: `server.refreshProviders` and
      `server.getProviderRuntimeModeLimits` carry a path, and the model picker refreshes
      them. The gateway could answer each project's folder with only its environment's
      providers and models.
    - Whether the picker and the composer follow that per-folder answer, rather than the
      host-wide config, is a phase 0 check.
    - If they do, D7 survives in practice. If not, an environment can only refuse a thread on
      a provider it does not allow, after the picker has offered it.
  - **Repositories are unaffected.** An environment can still show one project per
    repository (D3), each labeled with its environment. Alternatively, an environment can be
    a single project whose root holds every repository. That root is not a git repository,
    so T3 offers "Initialize Git" in place of the git actions. That is a choice, not
    something one host forces.
  - **Multi-org on one device needs one host per organization.** That is the reason for
    "per organization" above, and the hosted service still needs a wildcard.
  - **Projects come from berth.** T3's "add project" (a local path) has no meaning in it and
    is refused. People create environments in berth's UI, CLI, API or MCP.
- **Simplest variant: one host for the whole deployment.** Nothing requires one host per
  organization except a device that wants two organizations at once. Different people on
  different devices share the host's `environmentId` harmlessly, because each device only
  holds its own connection and the bearer decides the person and the organization. The
  pairing picks the organization; using another one on the same device means pairing again
  (phase 0 checks what the client does when it pairs a host it already knows). Teams come
  in phase 3, so this costs nothing until then, and it removes the wildcard everywhere,
  hosted service included.
- **Recommendation:** adopt it, with one host for the whole deployment, if phase 0 shows
  per-folder providers work, or if per-member
  providers are acceptable. It is simpler for
  everyone who connects, and it removes the wildcard from self-hosting. Keep D2 if providers
  per environment matter more, for example one environment on Claude and another on Codex
  with different settings.

## Auth

The gateway implements T3's auth endpoints itself, backed by berth's tables. These are the
routes the T3 client calls at the pin; their methods and payloads are read from T3's code in
phase 0.

| Route                                         | What berth does                                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `/api/auth/pairing-token`, pairing links | A member asks berth (UI, CLI, API, MCP) to connect; berth mints a one-time pairing token for (member, environment). |
| `/oauth/token`                           | Exchanges a pairing token or a refresh token for a bearer session.                                                  |
| `/api/auth/session`                       | Reports the session's scopes.                                                                                       |
| `/api/auth/websocket-ticket[/rpc]`       | Issues the short-lived ticket the client uses to open the RPC WebSocket.                                            |
| `/api/auth/clients/revoke`               | Revokes a connection; also available from berth's UI.                                                               |

A bearer session maps to exactly one member and one environment. Every call the gateway
handles is checked against them: the member must still belong to the organization, the
environment must still exist, and thread calls must target a thread the member may use.

The exact request and response shapes come from T3's contracts and its server at the pin.
Phase 0 reads them and records them in the gateway's inventory (below).

Keep T3's auth small, because it is the hardest part to emulate (T3's server auth has token
renewal, proof-of-possession and per-use tickets):

- The descriptor advertises only the capabilities berth implements
  (`ExecutionEnvironmentCapabilities`), so clients pair with a plain bearer. The same
  capabilities turn off T3 features berth does not offer (issues, pull requests, storage
  cleanup and others), which removes their handlers.
- Bearer only. The cookie route (`/api/auth/browser-session`), device approval, relay, peer
  links and guest shares are denied by name.
- Bearer and refresh tokens are stored hashed; WebSocket tickets are single-use.

## Every method has a policy

`routing/methods.json` today classifies the 279 RPC methods by the key that finds their
owner. v2 extends it into an inventory where every method and every HTTP route has one
policy:

| Policy   | Meaning                                                                                         | Examples                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `thread`   | Belongs to one thread. Forward to that thread's sandbox; wake it if the method is in the wake list. | `orchestration.dispatchCommand`, `terminal.open` with a thread's cwd, `vcs.status` in a thread |
| `native` | Answered by berth from Postgres or the build's manifest.                                        | server config, provider list, project list, thread list, settings, keybindings             |
| `static` | A fixed answer: an empty list, "not supported", a feature turned off.                           | usage sources, device hub, previews, integrations berth does not offer                     |
| `deny`   | Refused with a clear error.                                                                     | a terminal, file read or git call with no thread; anything not classified                    |

Rules:

- **Deny by default.** A method or route missing from the inventory is refused. Upgrading
  T3 can therefore never open a new way into the server.
- **The inventory is generated and checked.** A script reads the contracts at `T3_PIN`,
  lists every RPC method and every HTTP route (`environmentHttp.ts` also has the shell,
  thread snapshots and history, projects and uploads), and fails CI when one has no policy.
  v1's `bun run routing:check` is the start of this; it covers RPC methods only.
- **Everything a sandbox sends is untrusted.** A setup script or an agent controls the T3
  server in its sandbox. The gateway decodes each message with T3's schema, keeps only the
  thread and project ids of that sandbox, caps sizes, and never takes URLs or hosts from a
  sandbox or a manifest.
- **A thread call is only forwarded to that thread's sandbox.** The owner is found by thread id,
  then by a path inside the thread's workspace. A path outside every thread workspace is denied,
  not sent elsewhere. This closes v1's hole, where such calls ran on the server.

## Manifest

Without a sandbox per environment, the screens T3 shows before a thread exists need answers.
In v1's test, opening a project's "New thread" screen called `projects.readFile`,
`review.getDiffPreview`, `subscribeVcsStatus`, `server.refreshProviders` and
`server.getProviderRuntimeModeLimits`.

The build captures a manifest after the setup script, from the T3 server running in the build
sandbox, and stores it with the build:

- the provider list, their status, models and runtime limits, as that T3 server reports them
  with the environment's provider settings;
- per repository: default branch, branches, HEAD commit, and the files T3 reads on the
  project screen (which files exactly is a phase 0 finding);
- anything else phase 0 finds T3 needs before the first message.

The gateway answers the project screen from the manifest, so connecting T3 Code and browsing
an environment wakes nothing. A thread's own screens are answered by its sandbox.

## Providers

- Provider settings (enabled providers, binary options, models, environment variables for
  the agent) belong to the environment and are edited in berth, by those who may edit the
  environment. New threads get them at start.
- `server.updateSettings` from T3 Code is refused. T3's provider settings include
  `binaryPath` and `launchArgs` (`packages/contracts/src/settings.ts`): whoever sets them
  chooses what runs in every thread of the environment, with the personal credentials of
  the person who started it.
- Provider status in the manifest comes from the credentials berth holds, not from what the
  build saw.
- Credentials are not provider settings: they come from berth's credentials and reach the
  sandbox as described in [Security](05-security.md#secrets).

## Projects and repositories

- Every repository of an environment is a T3 project. An environment with no repository has
  one project, `workspace`, with an empty git repository so T3's git panel works.
- Paths must tell the gateway which thread a call belongs to, because 29 methods carry only a
  path. So each thread sandbox has the workspace under a root unique to the thread, as in v1
  (`/berth/<thread>/workspace/<folder>`). The project's root that the T3 client sees is
  berth's, and each thread points at its own folder (v1 rewrites the thread's
  workspace strategy to an existing worktree at that path).
- The build runs the setup script in a fixed folder; each thread sandbox exposes the snapshot's
  workspace under its unique root. v1 renames the folder, which breaks absolute paths a setup
  script bakes in (Python virtual environments, for example). Phase 0 picks between renaming,
  a symlink and a bind mount.
- Starting a thread in a project starts a sandbox that has every repository on disk; the thread's
  working directory is that project's folder.
- Project ids are berth's, stable for the environment's life. Project metadata (title, root,
  scripts) is `native`.

Open: a project's scripts and settings that T3 stores per project. Phase 0 decides whether
berth stores them per environment or per member.

## Threads

- Creating a thread (`orchestration.launchThread` and the first `dispatchCommand`) is the
  moment berth starts a sandbox. The gateway records the thread in its index, rewrites the
  workspace strategy to the project's folder in the new sandbox, and forwards.
- T3 generates thread ids in the client (`newThreadId`). The gateway refuses an id that
  already exists, so nobody can aim calls at someone else's thread.
- The thread list is `native`, so the sidebar works with every sandbox asleep. berth stores
  an allowlist of shell fields:
  - the title, encrypted with the organization's key;
  - ids, project, provider and model, runtime and interaction modes, branch;
  - status, run, archive, pin and settle timestamps and flags, and the PR and issue links.

  Every other field is omitted, or `null` where the schema requires it: the latest visible
  message, errors, the pending runtime request, the goal, tags, handoff and tool overrides.
  The client already shows shells with no latest message, for drafts.
- The gateway owns the shell stream it gives each client. `subscribeShell` takes an
  `afterSequence`, and the client drops events at or below its cursor. So the gateway
  numbers events itself, answers every subscription with a full snapshot of that member's
  threads, and then merges in what awake sandboxes send, after decoding it. v1's hub works
  this way.
- The title is generated by the provider inside the sandbox after the first message, and
  changes when the person renames the thread (`thread.metadata.update`) or regenerates the
  title. The gateway watches the shell events a sandbox streams while it is awake
  (`thread.metadata-updated` and the shell stream) and updates berth's copy. A rename sent
  while the sandbox sleeps wakes it, like any other command, so the sandbox's own copy stays
  the source.
- Messages are not stored by berth (D4). They come from the sandbox when it is awake.
- Deleting a thread deletes its sandbox. The worktree removal T3 sends after a delete is
  answered as done.

## Versions

- berth pins one T3 version (`T3_PIN`): the contracts the gateway uses and the `t3` package in
  the sandbox template.
- Upgrading means: move the pin, regenerate the inventory, classify new methods, rebuild the
  template, run the gateway's contract tests. New builds use the new template; old threads keep
  their sandbox until they end.
- A thread's sandbox keeps the T3 it was built with, while the gateway moves to new pins.
  When the pin moves, a sandbox gets the pinned `t3` on its next wake (phase 0 checks that
  this keeps the thread's history).
- T3 apps update on their own. If a client is ahead of the pin by a breaking protocol change,
  it fails against berth the same way it fails against any older T3 server. Track T3's
  releases and keep the pin close; the gateway reports its version in the descriptor so the
  client can show its own mismatch message.
