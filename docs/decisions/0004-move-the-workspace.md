# 4. Move the build's workspace into the thread's folder

Accepted.

## Context

Every thread starts from the same snapshot, so every thread's files sit at the same path.
The gateway decides which thread owns a path-keyed call by its path, so each thread needs a
path of its own, and git and T3 must report that path, not the snapshot's.

## Decision

A build clones into `/t3cloud/build/workspace`. A thread's sandbox, before T3 starts, runs
`mv /t3cloud/build/workspace /t3cloud/t/<thread>/workspace`. No symlink and no bind mount.

## Consequences

- Git, T3 and the agents see one real path per thread, and `threadIdFromPath` reads the
  owner from it.
- Tools that wrote absolute paths during setup (a Python virtual environment's scripts)
  point at the build path. Setup scripts should create such things relative to the
  workspace, or recreate them on first use.
