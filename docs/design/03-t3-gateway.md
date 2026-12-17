# T3 gateway

The gateway makes each berth environment look like a T3 Code server, without running one.
It speaks T3's protocol using T3's own contracts (`@t3tools/contracts`, Effect Schema, from
the commit in `T3_PIN`), answers what it can from Postgres, forwards a chat's calls to that
chat's sandbox, and refuses everything else.

## Hostnames and identity

- Each environment gets a hostname: `<environment-slug>.<berth-domain>`, for example
  `acme-api-7f3k.berth.example`. A path prefix does not work: the T3 client rewrites the
  path of every URL it builds (`environmentEndpointUrl`).
- `GET /.well-known/t3/environment` returns the environment's id (stable for its life), its
  name as the label, and the pinned T3 version as the server version.
- Renaming an environment changes the label, not the hostname or the id. Deleting it ends
  every connection to it.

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
environment must still exist, and chat calls must target a chat the member may use.

The exact request and response shapes come from T3's contracts and its server at the pin.
Phase 0 reads them and records them in the gateway's inventory (below).

## Every method has a policy

`routing/methods.json` today classifies the 279 RPC methods by the key that finds their
owner. v2 extends it into an inventory where every method and every HTTP route has one
policy:

| Policy   | Meaning                                                                                         | Examples                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `chat`   | Belongs to one chat. Forward to that chat's sandbox; wake it if the method is in the wake list. | `orchestration.dispatchCommand`, `terminal.open` with a chat's cwd, `vcs.status` in a chat |
| `native` | Answered by berth from Postgres or the build's manifest.                                        | server config, provider list, project list, thread list, settings, keybindings             |
| `static` | A fixed answer: an empty list, "not supported", a feature turned off.                           | usage sources, device hub, previews, integrations berth does not offer                     |
| `deny`   | Refused with a clear error.                                                                     | a terminal, file read or git call with no chat; anything not classified                    |

Rules:

- **Deny by default.** A method or route missing from the inventory is refused. Upgrading
  T3 can therefore never open a new way into the server.
- **The inventory is generated and checked.** A script reads the contracts at `T3_PIN`,
  lists every method and route, and fails CI when one has no policy (v1's
  `bun run routing:check` is the start of this).
- **A chat call is only forwarded to that chat's sandbox.** The owner is found by thread id,
  then by a path inside the chat's workspace. A path outside every chat workspace is denied,
  not sent elsewhere. This closes v1's hole, where such calls ran on the server.

## Manifest

Without a sandbox per environment, the screens T3 shows before a chat exists need answers.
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
an environment wakes nothing. A chat's own screens are answered by its sandbox.

## Providers

- Provider settings (enabled providers, binary options, models, environment variables for
  the agent) belong to the environment.
- Changing them in T3 Code's settings (`server.updateSettings`) saves them to the
  environment; berth pushes them to awake sandboxes and new chats get them at start. The
  manifest's provider list is refreshed on the next build, or on demand.
- Credentials are not provider settings: they come from berth's credentials and reach the
  sandbox as described in [Security](05-security.md#secrets).

## Projects and repositories

- Every repository of an environment is a T3 project. Its workspace root is
  `/workspace/<folder>` inside every chat sandbox of that environment.
- An environment with no repository has one project, `workspace`, at `/workspace`, with an
  empty git repository so T3's git panel works.
- Starting a chat in a project starts a sandbox that has every repository on disk; the chat's
  working directory is that project's folder.
- Project ids are berth's, stable for the environment's life. Project metadata (title, root,
  scripts) is `native`.

Open: a project's scripts and settings that T3 stores per project. Phase 0 decides whether
berth stores them per environment or per member.

## Chats

- Creating a thread (`orchestration.launchThread` and the first `dispatchCommand`) is the
  moment berth starts a sandbox. The gateway records the chat in its index, rewrites the
  workspace strategy to the project's folder in the new sandbox, and forwards.
- The thread list is `native`, from berth's chat index: id, project, owner, title, times.
  Messages are not stored by berth (D4). They come from the sandbox when it is awake, and
  from the T3 client's own cache meanwhile.
- Deleting a thread deletes its sandbox. The worktree removal T3 sends after a delete is
  answered as done.

## Versions

- berth pins one T3 version (`T3_PIN`): the contracts the gateway uses and the `t3` package in
  the sandbox template.
- Upgrading means: move the pin, regenerate the inventory, classify new methods, rebuild the
  template, run the gateway's contract tests. New builds use the new template; old chats keep
  their sandbox until they end.
- T3 apps update on their own. If a client is ahead of the pin by a breaking protocol change,
  it fails against berth the same way it fails against any older T3 server. Track T3's
  releases and keep the pin close; the gateway reports its version in the descriptor so the
  client can show its own mismatch message.
