# 6. One server with Effect HTTP routing

Accepted.

## Context

A self-hosted deployment serves the web UI, Better Auth, the t3cloud REST API and T3 Code
on one origin. T3 already uses Effect RPC with Effect's HTTP server for WebSocket upgrades.
Other requests used to pass through a catch-all handler and a second path matcher in the API.

## Decision

Keep one Bun process and one HTTP listener. Use Effect's `HttpRouter` for the route table
in `apps/server/src/http.ts`. This keeps the existing WebSocket upgrade, cancellation and
shutdown paths. Hono could serve the HTTP endpoints, but it would add a second router or
require replacing the Effect RPC integration.

- `server.ts` wires dependencies and owns startup and shutdown.
- `http.ts` assigns URL prefixes to their owners. Only unmatched web requests reach the SPA.
- `api/router.ts` registers paths from [the shared contract](0002-own-operation-layer.md).
  Operations sharing a path are grouped so the API can distinguish an unknown path from
  an unsupported method and return the existing error codes. The router checks the actor
  and permission, decodes input and encodes output.
- `api/handlers.ts` maps operation IDs to typed handlers. Adding an operation requires a
  handler and an isolation test. The route and the clients follow the contract.
- `gateway/` owns T3 sessions, protocol responses and routing policy. T3 requests never
  inherit the REST API's session or error handling.

## Consequences

Run one instance per database. The fleet serializes transitions per thread in memory.
The gateway holds live sockets and one-use tickets. On startup the fleet reconciles
interrupted builds and sandbox state under the assumption that it is the only owner.

If builds need independent capacity or must survive a server restart, extract the build
runner first. Give jobs durable ownership and recovery before running a second process.
Scaling the gateway would also require coordinating thread ownership and event delivery.
