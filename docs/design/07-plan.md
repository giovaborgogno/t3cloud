# Plan

Phases end on what is true when they are done, not on dates.

## Until v2 exists

v1 stays on `main` for personal use on one's own machine. The README should say plainly not
to deploy it where other people can reach it (see [Security](05-security.md#what-is-wrong-with-v1)).

## Phase 0: retire the risks

Small experiments, thrown away after; each ends in a finding recorded in this document or an
ADR.

1. **Gateway without a T3 server.** A stub that serves the descriptor and T3's auth routes on
   a hostname, and logs every call. Connect the T3 desktop app, the phone app and
   `app.t3.codes` to it. Record every method and route the client calls on: connect, project
   screen, new thread, open thread, settings. This is the input for the inventory's policies and
   the manifest.
2. **Hosted app reachability.** Whether `app.t3.codes` can reach a berth host (CORS, cookies,
   and `http://localhost:<port>` for local use). (Q1, Q3)
3. **Version skew.** Point a newer T3 app at a gateway pinned to an older version; record what
   breaks and what the client shows.
4. **Manifest capture.** From a build sandbox's T3 server, read the provider list, models,
   runtime limits and the project facts the stub saw requested.
5. **Contract to clients.** One operation, end to end: Effect `HttpApi` route, OpenAPI
   document, `HttpApiClient`, a generated CLI command and an MCP tool through `McpServer`
   over stdio.
   Decide here whether Effect's tooling holds (Q10) or the oRPC alternative is taken.
6. **Auth.** Better Auth with Drizzle 1.0 on Bun: Google and GitHub sign-in, organizations,
   a personal API key, and a device code login from a CLI. (Q9)
7. **Sandbox ingress.** Create a sandbox with `allowPublicTraffic: false` and
   `exposeLocalhostPorts: false`; check that the gateway reaches T3 with the traffic token
   and that nothing else can. (Q4)
8. **Hosting.** The image on the intended host (Render or another), with T3's WebSocket
   staying open through its proxy.
9. **Dependencies.** Build T3's contracts and its Effect into berth without v1's symlinks,
   and find out whether T3's patch to Effect matters.
10. **Workspace paths.** Rename, symlink or bind mount the snapshot's workspace under a
    thread-unique root, with a setup script that creates a Python virtual environment. Pass:
    git and T3 report the thread-unique path, not the real one, so path-keyed calls keep
    their thread.
11. **Repository skeleton.** `AGENTS.md`, `CLAUDE.md` importing it, and a `bun run check`
    that runs types, lint (including no comments), tests and the generated-file checks. The
    phase 0 experiments live in it.
12. **What the client needs from berth.** Which descriptor capabilities turn off which
    features; whether the client accepts a plain bearer; what a thread shows while its
    sandbox wakes, and whether T3's cache fills it; how a first message with an attachment
    works before the sandbox exists (`attachments.createUploadUrl` has no thread).
13. **T3 upgrade on wake.** Replace `t3` in a sleeping sandbox and check the thread's history
    survives.
14. **One host.** Pair one T3 app to one host with two environments as projects. Check that
    the model picker follows per-folder provider answers (D7) and what the client does when
    it pairs a host it already knows.

Done when: every item has a finding, and the decisions marked "Proposed" in the
[README](README.md#decisions) are confirmed or replaced.

### Findings (2026-12-17)

What phases 1 and 2 were built on. Items with no finding here were not run.

- **Hosted app (item 2, Q1).** `app.t3.codes` pairing to `http://localhost:8791` hangs in
  Chrome: the page waits on Chrome's local network access permission, which no page can
  answer. The T3 web client served by `t3 serve` on localhost pairs with berth and works
  end to end. For local use, point people at a local T3 client or the desktop app; a berth
  on an https host is the path for `app.t3.codes`.
- **Manifest (item 4).** A build starts T3 inside its sandbox, reads `server.getConfig`,
  keeps the enabled providers and each repository's branch and head, then stops it. Provider
  status reflects the build's credentials: without one, codex reports an error, and a turn
  fails with OpenAI's 401 from inside the sandbox.
- **Contract (item 5, Q10).** Settled for berth's own operation layer on Effect Schema
  ([ADR 0002](../decisions/0002-own-operation-layer.md)): one list of operations drives the
  REST router, the SDK, the CLI, `berth mcp` and the generated OpenAPI.
- **Auth (item 6, Q9).** Better Auth 1.7.30 with the Drizzle adapter on Drizzle
  1.0.0-rc.6 and Bun works: email (dev), organizations, API keys, device codes, bearer.
  Under `NODE_ENV=test` it skips the origin check unless `disableOriginCheck: false` is set
  explicitly; berth sets it.
- **Sandbox ingress (item 7, Q4).** Live on E2B: `allowPublicTraffic: false` and
  `exposeLocalhostPorts: false` work; the gateway reaches T3 with the traffic token. A
  limited network blocks hosts it does not list (the live test fetches example.com).
- **Dependencies (item 9).** T3's contracts are vendored under `t3/` at the pin and compile
  against npm `effect@4.2.0` without T3's patch
  ([ADR 0003](../decisions/0003-vendor-t3-contracts.md)).
- **Workspace paths (item 10).** A thread moves the build's workspace to
  `/berth/t/<thread>/workspace` with `mv` before T3 starts
  ([ADR 0004](../decisions/0004-move-the-workspace.md)). Git and T3 report that path.
- **Inventory.** At the pin: 279 methods (138 deny, 62 thread, 37 static, 27 path, 15
  native) and 74 HTTP routes, 10 allowed. Effect RPC handlers must return decoded values,
  not JSON ([ADR 0005](../decisions/0005-types-at-the-rpc-boundary.md)).
- **Client behavior (item 12).** A sleeping thread must not answer git status with "not a
  repository": T3 then offers to initialize git. The gateway replays the last status it saw
  and otherwise waits for the thread to wake. Terminal writes must keep their order; the
  gateway runs them in one lane per connection and thread.
- **One host (item 14).** One T3 client shows each environment as a project on one host.
  Its model picker lists codex and Claude; opencode does not appear even when a build
  offers it. The gateway refuses a launch or command whose model's provider the
  environment does not offer.
- **Wake.** A sleeping E2B sandbox wakes and serves a file in about 1.5 s.

## Phase 1: one person, self-hosted

- The repository layout of [Stack](06-stack.md#repository-layout).
- One person, one organization. The E2B key and the master key are deployment variables.
  Sign-in with Google or GitHub, closed to everyone but the owner.
- Builds without a lasting sandbox; threads with their own sandboxes; sleep and wake; the
  server watching every awake sandbox.
- The gateway with the generated inventory (RPC methods and HTTP routes), deny by default,
  native answers from Postgres and the manifest.
- Environments with zero or more repositories, and a `default` environment from the start.
- The CLI with `berth mcp` and a personal API key; a web UI with three screens
  (Environments, Credentials, Settings).
- The Docker image; v1 is retired.

Done when: a person self-hosts berth, connects T3 Code, runs threads in two environments
with different repositories and providers, and no T3 call can reach the server's machine (a
test suite tries every `deny` and unclassified method and route).

## Phase 2: many people on one deployment

- Sign-up for anyone, each with a personal organization, its own E2B key and its own data
  key.

Done when: two people on one deployment cannot see or touch each other's anything, proven by
tests that try.

## Phase 3: teams

- Organizations with members, roles (owner, admin, member) and invitations.
- Personal and shared credentials; private threads.
- An audit log, if a team asks for it.

## Phase 4: berth as a service

- Sandboxes on berth's own provider account, with quotas, usage metering and billing.
- Abuse controls for berth-paid sandboxes.
- Optional, opt-in: keep thread events so a lost thread can be replayed into a new sandbox.

## Open questions

| #   | Question                                                                                               | Settled by           |
| --- | ------------------------------------------------------------------------------------------------------ | -------------------- |
| Q1  | Partly settled: an https host, yes; `http://localhost` hangs on Chrome's local network permission. See Findings. | Phase 0, item 2 |
| Q2  | Settled: keep the title (encrypted) and metadata; content fields are `null`. See [T3 gateway](03-t3-gateway.md#threads). | Owner |
| Q3  | Do T3's desktop and phone apps accept any https host as an environment, and `localhost`? | Phase 0, item 2 |
| Q4  | Settled: yes, tested live. | Phase 0, item 7 |
| Q5  | Are a project's scripts and settings per environment or per member?                                    | Owner, after phase 0 |
| Q6  | Settled: berth never deletes a sandbox on its own; it holds the thread's history. | Owner |
| Q7  | How long are build logs kept?                                                                          | Owner                |
| Q8  | Settled: one host, no wildcard. | Owner |
| Q9  | Settled: yes for the plugins berth uses; `berth mcp` is stdio and needs no MCP plugin. | Phase 0, item 6      |
| Q10 | Settled: berth's own operation layer on Effect Schema; see ADR 0002. | Phase 0, item 5      |
| Q11 | Which Vercel UI library was meant: UI SDK (headless behaviors, beta) or AI Elements (chat components)? | Owner                |
| Q12 | The product choices in [Product](01-product.md#product-choices-that-shape-the-data-model).             | Owner                |
| Q13 | Settled: one host for the whole deployment, environments as projects (D2). | Owner |
