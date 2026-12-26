# 25. Start from a copy while a snapshot uploads

Accepted.

## Context

A build takes two snapshots: the sandbox image, once per size and T3 version, and
the environment. Every thread then starts from the environment's snapshot.

Instabox accepts a snapshot in under a second, then takes 36 to 73 seconds to
upload it. t3cloud waited for both uploads, so a first build took close to five
minutes, most of it with nothing left to do.

Instabox can also copy a running machine. The copy has the same disks, starts
clean, and takes about ten seconds because nothing is uploaded or downloaded.

## Decision

A provider may declare `forking` in its binding. Then:

- A snapshot is done when the provider accepts it. The build goes on, and is
  ready, while the upload finishes.
- Until it does, a sandbox that would start from that snapshot starts as a copy
  of the machine it was taken from. If the copy fails, it starts from the
  snapshot, which the provider holds until the upload ends.
- The source stays until its snapshots are saved, because removing it earlier
  loses them. t3cloud asks the provider rather than its own memory, so this also
  holds after a restart. The source is removed in the background.
- A snapshot that could not be saved is deleted. Its image or build is then
  gone like any other, and t3cloud builds it again.

Only Instabox declares it. The other providers keep waiting for their snapshots.

## Consequences

- A build can be ready up to a minute before its snapshot is safe. If the upload
  fails, the next thread asks for a new build instead of the build failing.
- A build's machine runs, and is paid for, until its upload ends, as it did when
  the build waited for it.
- What runs in the source is not copied, only its disks, as with a snapshot.
- After the upload, how fast a thread starts depends on how fast Instabox
  restores a snapshot, which we measured between 6 and 56 seconds.
