# 5. Decoded values at the RPC boundary

Accepted.

## Context

Effect RPC's server encodes what a handler returns with the method's schema, and its client
decodes what it receives. t3cloud's gateway answers some methods itself (static answers,
native answers built from Postgres) and forwards others to a sandbox's T3.

## Decision

Handlers return decoded (Type) values. Answers t3cloud writes as JSON go through
`fromJson(method, json)`; values received from a sandbox are already decoded and pass
through; anything t3cloud stores or publishes is turned back into JSON with `toJson`.

## Consequences

- A static answer that does not match T3's schema fails in t3cloud's tests, which decode every
  static and native answer, not in the user's client.
