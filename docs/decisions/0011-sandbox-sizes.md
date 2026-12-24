# 11. One recommended size, and disk as a choice

Accepted.

## Context

New environments started with 8 GB of memory and 20 GB of disk. A large monorepo with its
dependencies and build output doesn't fit there, and hosted coding agents give 16 GB of
memory and about 30 GB of disk. Some providers let you grow the disk only after the sandbox
exists, so t3cloud offered them with the disk they start with.

## Decision

A new environment asks for 4 vCPUs, 16 GB of memory and 30 GB of disk. When the account
allows less, it gets the nearest size the account has. Some providers don't say what a plan
allows and have a small free plan. Those start at the largest size of the free plan, and
the person raises it.

A provider with fixed sizes lists every disk that goes with each pair of vCPUs and memory.
Upstash, Vercel, Styne and Buddy give one disk per pair, so there is nothing to choose.

Freestyle, Agent37 and Instabox grow the machine that builds the image, before anything is
installed. The image keeps that size, so threads don't have to be resized one by one.

The workspace and the home folders live on the disk the person chose: `/data` at Instabox
and `/home/node` at Agent37. Both also have a small system disk, which package caches would
fill. Everywhere else the whole system is on it and the workspace stays at `/t3cloud`.

Agent37 sandboxes are virtual machines. Its cheaper containers stop at 4 vCPUs and can't run
Docker. Images and builds are saved as its own templates. The SDK would copy the whole
machine instead, which counts twice against the account's memory limit.

## Consequences

- Environments that exist keep their size.
- A larger memory takes longer to put to sleep where sleep keeps processes. At Agent37,
  32 GB took more than the minute the SDK waits, so t3cloud waits longer there.
- Docker inside an Agent37 sandbox needs its data folder in the home folder, because the
  system disk can't hold images.
- Some providers charge for the disk while a thread sleeps, so a larger disk costs more
  per thread.
- A thread's size is its build's. Changing it means building again.
