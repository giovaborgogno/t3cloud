# 10. Extend T3 Code through its own protocol

Accepted.

## Context

People should use cloud environments without forking T3 Code. T3 Code ships no plugins.
Custom frontends replace the desktop interface; they add nothing to the server or to the
mobile and hosted apps. T3 Code already knows how to use several environments, group
projects by repository, clone, show pull requests, and link machines.

## Decision

t3cloud stays an environment that speaks T3's protocol, and answers the parts T3's own
interface already uses:

- Projects carry the repository identity T3 computes, so local and cloud copies group.
- `projectClone.start` creates an environment and its build.
- Pull request and issue methods call GitHub with the person's own grant, or with the
  `GITHUB_TOKEN` they saved in Credentials when they haven't connected GitHub.
- `/mcp` and `/oauth/mcp` accept links from other T3 Code machines.

What T3 has no place for, such as setup scripts, secrets and snapshots, stays in our web UI.

A link is a `connection` with an access level. Its token opens `/mcp` alone, and a client's
token never opens `/mcp`. The gateway answers a fixed list of tools. For a single thread it
checks the owner and the link's access, then calls the same tool in that thread's sandbox,
so T3 enforces the permission modes there.

Only T3 Code registers as a client, with loopback redirects. Client ids are signed, not
stored, so registering costs nothing. A person approves a link with a pairing code from
t3cloud. T3 Code apps can't create that code themselves: it would let a paired app grant
access that outlives it.

## Consequences

- Every T3 Code client gets these features without an update of ours.
- `link.test.ts` runs the pinned T3 as the other machine: it links, moves a thread with
  uncommitted work and unlinks. It fails if T3 changes the exchange.
- T3 releases the original of a moved thread when the import answers `thread_not_found`.
  t3cloud sends that code only after it has removed what the failed import created.
- Uploads and approval codes live in memory. After a restart T3 uploads the work again,
  and a person who was approving a link starts over. A second server instance would need
  shared storage for both.
- GitHub is the only host for pull requests and issues.
- An organization has one person today, so a saved `GITHUB_TOKEN` is that person's own.
  Before organizations are shared, writes must require the person's own grant.
