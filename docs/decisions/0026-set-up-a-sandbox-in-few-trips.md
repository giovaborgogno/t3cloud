# 26. Set up a sandbox in few trips

Accepted.

## Context

Before T3 starts in a new sandbox, t3cloud installs the agents' launchers, their
sign-ins and GitHub access. It did that one command after another: make a folder,
write a file, set its mode, move it. Each one is a request to the provider.

At Styne a command takes about 0.1 seconds and nobody noticed. At Instabox it
takes about 2, so this step alone took 28 seconds of a thread's start.

## Decision

`placeFiles` makes folders, writes files with their modes and runs a command, in
one trip. The contents travel as the command's input, never in the command, so
they stay out of process lists and out of a provider's history of commands. Each
file is written beside its final path and then moved, so nobody reads half of one.

An adapter says how much input a command takes with `inputChars`. When it takes
none, as with E2B, or the files don't fit, the files are written one by one, as before.

Steps that don't need each other run at the same time: the launchers, each
sign-in, and GitHub access. Only the environment file waits, because it depends
on what the others found.

## Consequences

- A thread needs two trips in a row before T3 starts. A test counts them, so a new
  step that waits for its turn fails it.
- How long the provider takes to restore the snapshot does not change. Instabox
  took between 8 and 47 seconds for the same kind of snapshot.
- If one step fails, others may still be running when the sandbox is removed.
