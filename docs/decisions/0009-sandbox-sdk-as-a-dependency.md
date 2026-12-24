# 9. sandbox-sdk as a dependency, behind the gate

Accepted. Replaces the part of [decision 8](0008-one-gate-for-sandbox-providers.md) that
copies provider code by hand. The gate itself stays.

## Context

People who host t3cloud need sandboxes of 16 GB or more without a large monthly plan, and
no single provider suits everybody. Supporting thirteen more providers by copying their
adapters would leave us thirteen APIs to follow.

`@opencoredev/sandbox-sdk` covers them behind one interface. It is young and has one npm
maintainer. Version 1.6.0 and the vendor SDKs it loads run no install scripts, and the only
hosts named in its code belong to sandbox providers.

## Decision

`@opencoredev/sandbox-sdk` and the vendor SDKs it loads are dependencies pinned to exact
versions. `src/sandbox/sdk/bridge.ts` is the only code that drives an SDK provider, and
each provider has a small definition beside it with what the SDK leaves out or does
differently: limits, waking, keeping a sandbox running, deleting snapshots.

E2B keeps its own adapter. It is the default, the parity test covers it, and the SDK's E2B
adapter runs everything as root and destroys the sandbox when it can't clean up after a
command that timed out.

`packages/contract/src/sandbox-providers.ts` declares what each provider offers: sizes,
whether it can limit the internet, whether its URLs are private, and what survives sleep.
t3cloud refuses what a provider can't do instead of ignoring it. An environment that limits
its hosts never runs where the limit would not hold.

A provider is `tested` once `sandbox.live.test.ts` has passed against its real service. The
others are written from their documentation and listed as experimental in the docs.

An organization can save a key for several providers and uses one at a time. Every build and
sandbox records its provider, so existing threads stay where they started.

## Consequences

- Raising the SDK's version means reading its diff first, then running the live test for the
  tested providers.
- Providers without templates keep the T3 image as a snapshot. `sandbox_image` records it for
  each key, so a new key builds the image again and leaves the old one at the provider.
- Snapshots don't move between providers. Switching builds every environment again.
- A provider doesn't say whether two keys belong to the same account. Each sandbox records which
  key made it, so a sandbox that a new key can't find is kept as unreachable, not as deleted.
- Image builders, build sandboxes and threads are all rows of `sandbox`. A row leaves `awake` or
  `deleting` only once the provider confirmed it, and the sweep retries the rest, so a restart or
  a failed call can't leave a sandbox running unnoticed.
- Providers that end a sandbox on their own get a limit t3cloud keeps moving while it watches
  the sandbox. Maritime deletes the disk of an idle sandbox, so there only t3cloud pauses it.
- With public sandbox URLs, only T3's own sign-in protects a sandbox. The provider list says
  which ones those are.
- Docker runs threads on the machine that runs t3cloud, so only the operator can choose it,
  and never with open sign-up.
