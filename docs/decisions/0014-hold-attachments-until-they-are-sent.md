# 14. Hold attachments on the server until they are sent

Accepted.

## Context

T3 Code uploads a file as soon as it is attached, before the message is sent, and a new thread has
no sandbox then. Its clients no longer ask whether the server takes uploads. t3cloud refused
`attachments.createUploadUrl`, so no client could send an image or a file.

Starting a sandbox when a file is attached would pay for threads nobody starts, and the file
would be in the wrong place if the person then picked another project.

## Decision

The server takes the upload and keeps the bytes in a temporary folder. When a message goes out,
it uploads each file to that thread's sandbox with T3's own upload call, and changes the pending
ids in the message to the ones the sandbox gave. From there the sandbox's T3 owns the file.

Only the person who attached a file can see, remove or send it. A person can have 200 files and
512 MiB waiting. Files already sent make room first, and all of them go after a day.

A thread without a project starts in the default environment, the same one t3cloud already
announced as the scratch folder.

## Consequences

- A restart loses files that were not sent. T3 Code asks whether an upload is still there and
  uploads it again. A new thread whose file is gone is refused before it gets a sandbox.
- A file travels twice, and is limited to 50 MiB, which is what T3 allows through a relay.
- Resending a message reuses the copy the sandbox already has.
