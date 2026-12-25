# 17. A sandbox provider per environment

Accepted.

## Context

An organization could save keys for several sandbox providers and use one at a time. Projects
differ: one needs a large machine, another a host allowlist, another the cheapest sleep.
Switching the whole organization for one of them built every environment again.

Builds and sandboxes already recorded the provider and account that made them.

## Decision

An environment has an optional sandbox provider. Without one it follows the organization's
default, which is what the active provider was before. Existing environments follow it.

An environment can choose a provider the organization has a key for, or the one the server
runs on. Other variables an operator leaves set exist to reach older threads, so they are not
on offer.

Saving a key still makes its provider the default unless the call says otherwise, so scripts
keep working. Settings says otherwise: there, a second key only adds a choice.

What a provider can't do is checked against the environment's own provider. A move that would
drop a host allowlist is refused. A size has a nearest equivalent, so a move without one takes it.

## Consequences

- Changing the default builds again only the environments that follow it.
- Threads start from the previous build, at the previous provider, until the first build at the
  new one is ready.
- Listing the providers asks each one with a key for its limits. The gate keeps the answers for
  ten minutes.
- If an environment's provider has no key any more, for example after the server changes its own,
  the environment isn't built again and **Rebuild** says which key is missing. It doesn't fall
  back to the default, whose limits may differ.
