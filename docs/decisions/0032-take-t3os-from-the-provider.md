# 32. Take t3os from the provider

Accepted.

## Context

[t3os](https://github.com/pingdotgg/t3os) gives every agent session its own screen. People want it in
their sandboxes, but it is made for a real PC.

We first ran its installer on plain Ubuntu ourselves. It worked, but it needed stand-ins for systemd
and several steps turned off, the image grew to 7 GB, and any t3os release could break it. Instabox
already maintains a t3os template with systemd running.

## Decision

- An environment has a system: Linux, or t3os where the provider has a t3os template of its own.
  Other providers refuse it.
- t3cloud names the template and installs its own agents on top, as on Linux.
- A thread gets the `desktop` tools when its sandbox has t3os's screens, not when its environment says
  t3os. A thread keeps the system it started with after the environment changes.

## Consequences

- The provider decides the t3os version and what comes with it.
- Only Instabox runs t3os for now. Another provider needs `t3os` in its `systems` and the template's
  name in its adapter.
