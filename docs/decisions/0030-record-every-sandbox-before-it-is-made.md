# 30. Record every sandbox before it is made

Accepted. Extends [decision 27](0027-let-a-deploy-finish-what-it-started.md) from threads to builds.

## Context

A sandbox t3cloud has no record of runs or sleeps at the provider until someone deletes it by
hand. Since decision 27 a thread's sandbox is on record before the provider makes it. Two ways
to lose one were left:

- The sandbox of a build, and the one that makes an image, were recorded after they existed.
  Making one can take most of a minute, and a deploy in that minute lost it.
- When a provider did not answer in time, t3cloud took the sandbox as never made.

## Decision

- Builds and images follow the same order as threads: write the row, make the sandbox with the
  row's id as a label, then record its address.
- When making a sandbox fails, t3cloud looks for it by that label, unless the provider refused
  the request (bad key, no quota, bad request, missing snapshot).
- A sandbox that is not listed yet may still appear. t3cloud looks again after ten minutes, and
  only then forgets it.

We did not add a sweep that deletes every sandbox without a record. After restoring an older
backup of the database, or with a copy of it in use elsewhere, that sweep would delete the
sandboxes of real threads. t3cloud only deletes what its own records say it was making.

## Consequences

- Sandboxes lost before this change are not found. They have to be deleted at the provider.
- A sandbox that could not be found at first can stay for ten minutes or a little longer.
