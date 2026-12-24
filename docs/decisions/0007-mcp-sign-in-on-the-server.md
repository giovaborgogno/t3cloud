# 7. MCP sign-ins stay on the server

Accepted.

## Context

T3 Code signs in to MCP servers itself and stores the refresh token on the machine that
runs the agent. With t3cloud every thread is another machine. Passing the refresh token to
each sandbox would let any of them use it, and servers that rotate it would sign out all
the others at the first renewal.

## Decision

The t3cloud server is the OAuth client. It answers T3's sign-in methods, seals each grant
per user in `mcp_grant` and renews it. Sandboxes get the access token only, in the file
where their own T3 keeps grants, so T3's gateway adds it to each request.

Server configurations travel through T3's settings. t3cloud records the names it sent to
each sandbox, so it can remove them later without touching servers added inside a thread.

## Consequences

- One sign-in serves every thread, and a renewal doesn't restart an agent session.
- The file format belongs to T3. `mcp.test.ts` runs the pinned T3 and fails if it changes.
- The server requests URLs that users enter. `core/outbound.ts` only reaches public HTTPS
  addresses, except with local sandboxes. Other servers are left to the sandbox's own T3.
- T3's permission for its tools settings also covers provider settings. The gateway keeps
  refusing changes to what the environment owns.
