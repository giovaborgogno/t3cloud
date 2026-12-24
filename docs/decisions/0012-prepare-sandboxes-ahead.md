# 12. Prepare a thread's sandbox while its message is written

Accepted.

## Context

A new thread waited for its sandbox to be created, for the sign-ins to be installed and for T3 to start.
Almost none of that depends on the thread. Threads also started from the build's commits,
however old the build was.

T3 Code has no event for typing. Its composer does call `server.refreshProviders` with the
project's path and an agent, when it opens and as the person types. t3cloud never answers with
the workspace snapshot it asks for, so it asks up to three times and then stops for a while.

## Decision

Starting a thread has two steps. *Preparing* creates the sandbox, installs the sign-ins, starts T3
and moves the code to the newest commit. *Claiming* moves the workspace into the thread's folder,
applies the person's settings and creates the projects. A thread that finds no prepared
sandbox does both in a row, so there is one path to test.

The composer's call prepares a sandbox. There is one per person, for five minutes, in memory. A
thread takes it only if a hash of everything it was prepared with still matches: the build, the
provider account, the variables, the agents and their accounts, and the GitHub account.
Otherwise t3cloud removes it and starts another.

Code only moves by fast-forward. The fetch has a time limit and the merge doesn't, because
stopping a merge halfway would leave a broken checkout. Nothing here can stop a thread from starting.

A schedule would rebuild environments nobody uses. Instead a thread that finds new commits starts a
build when the last one, successful or not, is more than a day old.

## Consequences

- A person who opens the message box and leaves pays for five minutes of a sandbox.
- T3 starts in the sandbox's root folder, because the thread's folder has no name yet.
- A sandbox without a thread or a build is a prepared one. A restart removes those.
- If T3 Code stops making that call, threads start as slowly as before and nothing breaks.
