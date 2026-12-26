# 19. A project for every environment

Accepted.

## Context

T3 Code shows projects with the same repository as one, across machines, and offers one
checkout per machine in **Run on**. t3cloud is one machine to T3, so of two environments
with the same repository only one could be reached. Since an environment chooses its own
[sandbox provider](0017-a-sandbox-provider-per-environment.md), having two is ordinary.

## Decision

For each repository, the project of the oldest environment keeps T3's own identity and joins
the local copies. Every other project with that repository gets an `origin` in its identity
with a key of its own, `<repository>#<project>`, and the environment's name. T3 groups by
`origin` when there is one. The rest of the identity stays the repository's, because pull
requests, issues and moved threads are matched by it.

We considered:

- **Each environment as a T3 machine.** All of them would appear in **Run on**. But T3 knows
  a machine by its address without the path, so each would need its own domain, and each
  device would have to be paired with each environment, new ones included.
- **No grouping in t3cloud.** Every environment would be reachable, but a local project could
  no longer run its threads in the cloud.
- **T3's "Keep separate" setting.** It works, but everyone would have to find it, on each device.

## Consequences

- A new environment never changes how the existing ones appear. Adding a repository to an
  older environment, or deleting the oldest one, passes its place on, so every change
  announces all the organization's projects.
- **Run on** offers the oldest environment only. The others are chosen in the project list.
- What follows `#` is dropped when T3 makes a link from the key, so prompt links still name
  the repository.
