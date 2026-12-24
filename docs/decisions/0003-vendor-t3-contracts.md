# 3. Vendor T3's contracts at the pin

Accepted.

## Context

`@t3tools/contracts` is a private package. v1 reached it through a checkout of T3 Code and
symlinks into its `node_modules`, including T3's patched Effect.

## Decision

`t3/` holds a copy of T3's contracts and three runtime files at `T3_PIN`, with T3's MIT
license, copied by `bun run t3:vendor`. They compile against npm `effect@4.2.0`; T3's patch
only adds type declarations t3cloud does not use.

## Consequences

- Installs, tests and the Docker build need no network and no T3 checkout.
- `bun run check` fails when `t3/` and `T3_PIN` disagree, or when T3 adds a method or route
  the inventory has no policy for.
