# Security

## What is wrong with v1

- **The server runs a T3 Code server.** Any T3 call that does not belong to a sandbox goes to
  it: a terminal opened with no project, file reads, git. That is a shell on the machine
  that runs berth.
- **That shell can read the hub's secrets.** v1 removes `BERTH_MASTER_KEY`, `DATABASE_URL`
  and `E2B_API_KEY` from the T3 server's environment, but the shell runs as the same user as
  berth, which can read the berth process's environment and files.
- **One user, one key.** There is no notion of people or tenants; the admin token is the
  whole of authorization.

So v1 is acceptable only for one person on their own machine. v2 fixes the cause instead of
the symptoms: nothing on the server executes user input.

## Principles

1. **No execution on the server.** No T3 server, no shell, no user-provided code. Setup
   scripts, agents, git and terminals run only in sandboxes.
2. **Deny by default** at the gateway (see [T3 gateway](03-t3-gateway.md#every-method-has-a-policy))
   and in the control plane: every operation declares the permission it needs.
3. **Tenant from the credential, never from the request.** The organization comes from the
   session, API key or token; ids in a request are checked against it.
4. **Secrets are write-only** for every client and never leave the server except into a
   sandbox start or a provider network rule.

## Authentication

| Caller            | How it authenticates                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| Web UI            | Better Auth session cookie after Google or GitHub sign-in.                                                      |
| CLI               | `berth login` uses the device authorization grant: the CLI shows a code, the person approves it in the browser. |
| Scripts, CI, agents | A personal API key in `BERTH_API_KEY`, read by every CLI command and by `berth mcp`. Shown once, revocable. |
| MCP clients       | `berth mcp` over stdio, with the CLI's login or API key. Hosted MCP with OAuth comes later.                      |
| T3 Code           | Pairing token, then T3 bearer sessions issued by berth's gateway, one per member and environment.               |
| Gateway → sandbox | A T3 token minted inside each sandbox at start, stored encrypted, never sent to clients.                        |

## Authorization

Roles: owner, admin, member, through Better Auth's access control. Each operation in the
contract names its permission; the core checks it before doing anything.

| Permission                                    | owner | admin | member                         |
| --------------------------------------------- | ----- | ----- | ------------------------------ |
| Manage organization, sandbox account, billing | ✓     |       |                                |
| Manage members, API keys                      | ✓     | ✓     |                                |
| Create and edit environments                  | ✓     | ✓     |                                |
| Manage shared credentials                     | ✓     | ✓     |                                |
| Personal credentials, connect, thread           | ✓     | ✓     | ✓                              |
| See all sandboxes (not thread content)          | ✓     | ✓     | own only                       |

## Secrets

- **Envelope encryption.** A master key (from the deployment's settings, or a KMS later)
  wraps one data key per organization; each organization's values are encrypted with its
  data key (AES-256-GCM, as in v1's vault). Rotating an organization's key re-wraps or
  re-encrypts only that organization.
- **Delivery.**
  - `inside`: written to the sandbox's environment file at start. The agent can read it.
    Never written into a snapshot: builds remove it before the snapshot, threads get it at start.
  - `outbound`: the sandbox gets a placeholder; the provider's egress replaces the header on
    requests to the listed hosts (E2B network rules). The real value never enters the sandbox.
- **Git.** A credential helper in the template hands `GITHUB_TOKEN` to git for github.com, in
  either delivery mode (already in v1).
- **Changing where a secret goes needs its value again.** Changing a secret's delivery mode
  or its hosts asks for the value again. Otherwise, pointing it at a new host would hand the
  value to whoever made the change.
- **Never logged.** Logs carry secret names, never values. Masking known values in build
  logs is best effort.
- **What a build sees, everyone sees.** A setup script can copy a secret anywhere on disk,
  and the snapshot keeps it. So builds get only the organization's shared secrets, never
  personal ones. Snapshots are filesystem-only, as in v1, so process memory is not kept.
- **Whoever can edit an environment controls what runs in its threads**, and so can reach the
  personal credentials of the people who use it. Only owners and admins edit environments.
- **Whoever holds the E2B key can read every sandbox.** Private threads protect members from
  each other, not from the organization's owner or the deployment's operator.
- **A personal organization owns its credentials.** With one member, there is no split
  between personal and shared credentials: everything is the organization's, so a first
  build can clone a private repository. The split appears when a second member joins.

## Sandboxes

- Each thread has its own micro-VM. Threads do not share disks or processes.
- No public ingress. Sandboxes are created with `allowPublicTraffic: false`, so every request
  needs E2B's traffic access token as well as the T3 token, and with
  `exposeLocalhostPorts: false`. Only berth holds both tokens. Phase 0 tests it live (Q4).
- Network: full internet, or the environment's allowlist enforced by the provider.
- Sandboxes are tagged with berth's ids, so cleanup can find and kill what berth no longer
  knows.

## Threats and answers

| Threat                                           | Answer                                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| A member reaches the server's machine through T3 | No T3 server and no execution on the server; unknown calls are denied.                 |
| A member reads another organization's data       | Organization from the credential; repositories scope every query.                      |
| A member reads another member's thread             | If threads are private (product choice 2), the gateway checks ownership on every thread call. |
| A leaked pairing link                            | One-time, short-lived, bound to the member and environment; revocable connections.     |
| A malicious setup script or agent                | Runs in its own VM with its environment's secrets and its starter's credentials; outbound secrets stay outside; what it sends the gateway is decoded and checked. |
| A member changes what runs in others' threads    | `server.updateSettings` from T3 is refused; only environment editors change provider settings in berth. |
| Strangers sign up on a self-hosted berth         | Sign-up is closed by default: first account is the owner, then an email allowlist.     |
| Abuse of berth-paid sandboxes (mining, spam)     | Not possible while organizations bring their own key (D9); quotas when berth pays.     |
| A stolen database dump                           | Secret values are encrypted with keys the dump does not contain.                       |
| A T3 upgrade adds a dangerous method             | Deny by default; CI fails until the method has a policy.                               |
