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
   and `http://*.localhost` for local use). (Q1, Q3)
3. **Version skew.** Point a newer T3 app at a gateway pinned to an older version; record what
   breaks and what the client shows.
4. **Manifest capture.** From a build sandbox's T3 server, read the provider list, models,
   runtime limits and the project facts the stub saw requested.
5. **Contract to clients.** One operation, end to end: Effect `HttpApi` route, OpenAPI
   document, `HttpApiClient`, a generated CLI command and an MCP tool through `McpServer`.
   Decide here whether Effect's tooling holds (Q10) or the oRPC alternative is taken.
6. **Auth.** Better Auth with Drizzle 1.0 on Bun: Google and GitHub sign-in, organizations, API keys, a
   device code login from a CLI, and an MCP client completing OAuth. (Q9)
7. **Sandbox URL protection.** Whether E2B can require more than the T3 token to reach a
   sandbox's port. (Q4)
8. **Hosting.** Wildcard DNS and TLS on the intended host (Render or another). (Q8)
9. **Dependencies.** Build T3's contracts and its Effect into berth without v1's symlinks,
   and find out whether T3's patch to Effect matters.
10. **Workspace paths.** Rename, symlink or bind mount the snapshot's workspace under a
    thread-unique root, with a setup script that creates a Python virtual environment.

Done when: every item has a finding, and the decisions marked "Proposed" in the
[README](README.md#decisions) are confirmed or replaced.

## Phase 1: v2 for one organization

- The repository layout of [Stack](06-stack.md#repository-layout); `contract`, `core`, `db`,
  `vault`, `sandbox`, `gateway`, `sdk`.
- Builds without a lasting sandbox; manifest; threads with their own sandboxes; sleep and wake;
  cleanup worker.
- The gateway with the generated inventory, deny by default, native answers from Postgres and
  the manifest.
- Environments with zero or more repositories; providers per environment.
- CLI and a minimal web UI: environments, builds, credentials, connect, sandboxes.
- Personal organizations only, sign-in with Google or GitHub.
- The Docker image; v1 is retired.

Done when: a person self-hosts berth, connects T3 Code, threads in two environments with
different repositories and providers, and no T3 call can reach the server's machine (a test
suite tries every `deny` and unclassified method).

## Phase 2: teams

- Better Auth organizations, roles, invitations; a data key per organization.
- Each organization's own sandbox account (bring your own E2B key).
- Personal and shared credentials; private threads.
- API keys, the MCP server with OAuth, `berth mcp` over stdio.
- Audit log and the Activity screen.

Done when: two organizations on one deployment cannot see or touch each other's anything,
proven by tests that try.

## Phase 3: berth as a service

- Sandboxes on berth's own provider account, with quotas, usage metering and billing.
- Abuse controls for berth-paid sandboxes.
- Optional, opt-in: keep thread events so a lost thread can be replayed into a new sandbox.

## Open questions

| #   | Question                                                                                               | Settled by           |
| --- | ------------------------------------------------------------------------------------------------------ | -------------------- |
| Q1  | Can `app.t3.codes` reach a berth host (CORS, mixed content), including `http://*.localhost`?           | Phase 0, item 2      |
| Q2  | Settled: keep the title (encrypted) and metadata; content fields are `null`. See [T3 gateway](03-t3-gateway.md#threads). | Owner |
| Q3  | Do T3's desktop and phone apps accept any https host as an environment, and `*.localhost`?             | Phase 0, item 2      |
| Q4  | Can E2B restrict a sandbox's public port beyond the T3 token?                                          | Phase 0, item 7      |
| Q5  | Are a project's scripts and settings per environment or per member?                                    | Owner, after phase 0 |
| Q6  | Does berth ever delete old threads' sandboxes on its own (a retention per organization)?                 | Owner                |
| Q7  | How long are build logs kept?                                                                          | Owner                |
| Q8  | Does the hosting choice support wildcard domains with TLS?                                             | Phase 0, item 8      |
| Q9  | Do Better Auth's plugins work with Drizzle 1.0 on Bun (the MCP plugin needs a fetch transport on Bun)? | Phase 0, item 6      |
| Q10 | Are Effect 4's `HttpApi`, `cli` and `McpServer` mature enough to build every client on?                | Phase 0, item 5      |
| Q11 | Which Vercel UI library was meant: UI SDK (headless behaviors, beta) or AI Elements (chat components)? | Owner                |
| Q12 | The product choices in [Product](01-product.md#product-choices-that-shape-the-data-model).             | Owner                |
| Q13 | One host per organization, with environments as projects, instead of one host per environment? Pairing once per device, at the risk of providers per environment (phase 0 checks whether T3's per-folder provider snapshots keep them). See [T3 gateway](03-t3-gateway.md#alternative-under-review-one-host-per-organization-q13). | Owner |
