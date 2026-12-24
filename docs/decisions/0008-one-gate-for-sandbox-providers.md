# 8. One gate for every sandbox provider

Accepted.

## Context

Bigger sandboxes on E2B need a paid plan and a request to its support, so people who host
t3cloud need other providers. `opencoredev/sandbox-sdk` already covers many of them behind
one interface, but it is young, has one npm maintainer and would handle the API keys of
every organization. Its E2B adapter also differs from what t3cloud needs: it runs everything
as root, and it destroys a sandbox when it can't clean up after a timeout.

## Decision

`src/sandbox/gate.ts` is the only `SandboxProvider`. It picks an adapter by
`account.provider`, E2B and local sandboxes included. The gate owns what is the same
everywhere: the image recipe, the output limits, the ten minute window and the caches.

Adapters live in `src/sandbox/sdk` and implement `SandboxAdapter`. The code there is adapted
from `opencoredev/sandbox-sdk` at commit 432656d, eleven days after its 1.6.0 release (MIT,
notice in `sdk/LICENSE`), and brought in part by part as t3cloud needs it. It is not a dependency.

The official `e2b` package is a development dependency. `sandbox-gate.test.ts` runs the same
script through it and through the gate, against a fake E2B, and compares requests and answers.

One request differs on purpose. The official package gives a background command 60 seconds
unless told otherwise, and E2B kills it then: a live run showed the process gone after 76
seconds, and alive when started through the gate, which sets no deadline.

## Consequences

- A new provider is one adapter and one entry in `server.ts`. It still needs its own answer
  for installing T3, for its size limits and for authenticated URLs.
- Snapshots stay with the provider that made them. Changing provider means building the
  environment again, and existing threads stay where they are.
- Changes in E2B's API are ours to follow. Raising the `e2b` version and running the parity
  test shows what its package now does differently. The fake doesn't prove what E2B does:
  `e2b.live.test.ts` does.
- Upstream fixes don't arrive by themselves.
