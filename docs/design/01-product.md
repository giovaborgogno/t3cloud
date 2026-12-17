# Product

## Concepts

| Concept         | What it is                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| Organization    | The tenant. Everyone gets a personal one at sign-up; a team is one with more members. Optional to see.        |
| Member          | A person in an organization, with a role: owner, admin or member.                                             |
| Environment     | A recipe for sandboxes: repositories (zero or more), setup script, variables, secrets, network, providers.    |
| Build           | One run of an environment's recipe that ends in a snapshot. Threads start from the latest good build.           |
| Thread          | A conversation with an agent in T3 Code. Each thread has its own sandbox, started from a build.               |
| Sandbox         | A micro-VM at the sandbox provider (E2B first). It sleeps when idle and keeps its disk.                       |
| Credential      | A login for agents and git (Claude, OpenAI, GitHub, anything else). Personal or shared with the organization. |
| Connection      | A member's pairing of one T3 Code app with one environment.                                                   |
| Sandbox account | The provider account sandboxes run on: the organization's own E2B key, later berth's.                         |

An environment appears in T3 Code as one environment (a machine, in T3's words). Its
repositories appear as projects inside it. Its threads are T3's threads.

```
T3 Code app
└── environment "acme-api"        ← berth environment, own hostname and pairing link
    ├── project "api"             ← repository 1
    │   ├── thread "fix login"      ← sandbox A
    │   └── thread "add billing"    ← sandbox B
    └── project "web"             ← repository 2
        └── thread "new navbar"     ← sandbox C (has both repositories on disk)
```

## Personal first, teams optional

Most people use berth alone, so berth must feel like a personal tool:

- Signing up creates a personal organization with the person as its owner. It holds their
  environments, credentials and sandbox account.
- The UI and the CLI do not mention organizations until the person creates a team or is
  invited to one. Then an organization switcher appears.
- A team is an organization with members. Sharing environments and credentials is what it
  is for.
- In the data model there is one path: everything belongs to an organization, whether it is
  personal or a team. That keeps the code simple, and moving from personal to a team
  changes no tables.

## Who does what

- **Owner or admin**: creates the organization, sets the sandbox account, invites people,
  manages shared credentials, creates and edits environments.
- **Member**: adds personal credentials, connects T3 Code to environments, threads. Can create
  environments if the organization allows it.
- **Agent or script**: does any of the above through the CLI, the API or the MCP server with
  the permissions of the person or API key it acts for.

## Flows

### First run

1. Sign in with Google or GitHub. berth creates a personal organization.
2. Add the sandbox account: paste an E2B API key. berth checks it and builds its template.
3. Add credentials: Claude subscription token, OpenAI key, GitHub token. Personal by default.
4. Create an environment (below).
5. Connect T3 Code: berth shows a pairing link, a QR code for the phone app and a button for
   `app.t3.codes`. The environment shows up in T3 Code.
6. Start a thread in T3 Code. berth starts a sandbox from the build and the agent runs there.

The same steps work from the CLI (`berth login`, `berth env create`, `berth connect`) and
from an agent through MCP.

### Create or edit an environment

1. Name.
2. Repositories: zero or more, each with an optional branch and folder name.
3. Setup script: bash, runs once per build in the workspace folder, with every repository
   cloned into it.
4. Variables (plain) and secrets (encrypted; inside the sandbox, or injected on the way out).
5. Network: full internet, or a list of allowed hosts.
6. Agent providers: which ones the environment offers and their settings.
7. Save. A build starts; its log streams live. When it ends, new threads use it.

Editing starts a new build. Threads that already exist keep their sandbox and their disk; only
new threads use the new build.

### Thread lifecycle

- First message of a new thread: berth starts a sandbox from the latest good build.
- Idle for the environment's idle time (5 minutes by default): the sandbox sleeps.
- Message, terminal or file action in that thread: the sandbox wakes.
- Opening a thread wakes its sandbox. In v1's test it was awake in under a second.
- Deleting the thread in T3 Code: berth deletes the sandbox.
- Pinned threads and archived threads keep their sandbox asleep; nothing is deleted by berth on
  its own unless the organization sets a retention (open question Q6).

## Screens

Low fidelity: what each screen shows and does, not how it looks. The visual design comes
later and may change; the list of screens and what they need from the data model should
not.

```
┌ Sidebar ─────────┐┌ Environments ───────────────────────────────── [New environment] ┐
│ acme ▾           ││ Name       Repositories        Last build      Threads  Connect     │
│ Environments     ││ acme-api   api, web            ready 2h ago    3      [Connect]   │
│ Credentials      ││ scratch    (none)              ready 1d ago    1      [Connect]   │
│ Sandboxes        ││ data-jobs  jobs                failed          0      [Connect]   │
│ Activity         │└───────────────────────────────────────────────────────────────────┘
│ Settings         │
└──────────────────┘
```

| Screen          | Shows                                                                              | Does                                            |
| --------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------- |
| Sign in         | Google or GitHub sign-in                                                           | Signs in, approves a CLI login code (`/device`) |
| Onboarding      | Checklist: sandbox account, credentials, first environment, connect T3 Code        | Links to each step                              |
| Environments    | Name, repositories, last build, thread count                                         | Create, open, connect                           |
| Environment     | Tabs: General, Repositories, Setup, Variables and secrets, Network, Agents, Builds | Edit (starts a build), rebuild, delete, connect |
| Build           | Status, live log, the snapshot it produced, which settings it used                 | Cancel, retry                                   |
| Connect T3 Code | Pairing link (hidden until revealed), QR code, "Open in app.t3.codes", connections | Create a link, revoke a connection              |
| Credentials     | Personal and shared, how each is delivered, hosts it is injected on                | Add from presets, rotate, remove                |
| Sandboxes       | Every sandbox: environment, thread, owner, state, idle time, build                   | Sleep, wake, delete                             |
| Activity        | Audit log: who changed what, builds, connections                                   | Filter                                          |
| Settings        | Sandbox account, API keys, usage; for a team also members, invitations and roles   | Invite, change role, rotate keys                |

Library: shadcn/ui on React (see [Stack](06-stack.md#web-ui)).

## Product choices that shape the data model

These are open on purpose. Each changes tables or permissions, so settle them before the
data model is final.

1. **Whose credential does a thread use?** Proposed: the thread's owner's personal credential
   wins over a shared one with the same name. Then commits and agent usage are attributed to
   the person who threads. Needs `credential.owner_user_id` nullable (null means shared).
2. **Who sees whose threads?** Proposed: threads are private to the member who started them;
   owners and admins see sandboxes (not content) in the Sandboxes screen. Needs
   `thread.owner_user_id` and per-user filtering in the gateway.
3. **Are builds immutable?** Proposed: yes. A build records the settings it used; editing an
   environment makes a new build. Needs `build.settings` as a frozen copy.
4. **Branch per thread?** Proposed: a thread starts on the repository's default branch and the
   agent creates branches. A "start this thread on branch X" option would need
   `thread.start_ref`.
5. **Can a thread move to another environment or build?** Proposed: no. A thread lives and dies
   with its sandbox.
6. **Which credentials does a build use?** A build's snapshot is shared by every member of
   the environment, so whatever a build clones or writes with a personal token becomes
   readable by all of them. Proposed: builds use shared credentials only; personal ones
   reach a thread at its start and are never in a snapshot.
7. **What does an organization pay for, later?** Sandbox time, builds, seats. Affects usage
   tables only when berth runs sandboxes on its own account.
