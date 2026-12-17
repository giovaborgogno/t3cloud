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

A person working alone needs only three of these: environment, thread and credential. The
UI shows a build as an environment's state and a sandbox as a thread's state, and hides
organizations and members until a team exists.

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

1. Sign in with Google or GitHub. berth creates a personal organization and an environment
   called `scratch` with no repositories.
2. Add one agent credential (a Claude subscription token or an OpenAI key, for example).
3. Connect T3 Code: one button that opens T3's hosted pairing page for berth
   (`app.t3.codes/pair`). `scratch` shows up in T3 Code.
4. Start a thread. The first build needs a sandbox account, so berth asks for the E2B key
   there if it does not have it, with one sentence on why. On a self-hosted berth the key
   is a deployment variable and this step does not exist.
5. Add repositories when you want them: a GitHub token, then an environment with repos.

The same steps work from the CLI (`berth login`, `berth env create`, `berth connect`) and
from an agent through MCP.

### Create or edit an environment

One page, one form. Only the name is required:

1. Name.
2. Repositories: zero or more URLs. Each is cloned on its default branch into a folder named
   after it.
3. Setup script: bash, runs once per build in the workspace folder, with every repository
   cloned into it.
4. Variables: one list. A row marked secret is encrypted and write-only. A secret goes into
   the sandbox by default; "inject on the way out" with a list of hosts is a per-row option.
5. Network: full internet by default; "restrict to these hosts" is an option.
6. Agent providers: which ones the environment offers and their settings.
7. Save. A build starts. Its status and live log show on the same page; when it ends, new
   threads use it.

Editing starts a new build. Threads that already exist keep their sandbox and their disk; only
new threads use the new build.

### States people see

Every environment and every thread is in one of these, and T3 Code or berth's page says which:

| State     | Environment                       | Thread                                                         |
| --------- | --------------------------------- | -------------------------------------------------------------- |
| building  | first build running, live log     | waits for the build, then starts                               |
| ready     | a good build exists               | asleep or awake; opening it wakes it                           |
| failed    | the last build failed, log, retry | the thread can't start; the error says why and links the log  |
| waking    |                                   | the sandbox is resuming; if it fails, the error says why       |
| gone      |                                   | the sandbox was lost; its history is lost with it              |

A thread built from an older build says so, with a button to start a new thread on the
latest one.

### Thread lifecycle

- First message of a new thread: berth starts a sandbox from the latest good build.
- Idle for the environment's idle time (5 minutes by default): the sandbox sleeps.
- Message, terminal or file action in that thread: the sandbox wakes.
- Opening a thread wakes its sandbox. In v1's test it was awake in under a second.
- Deleting the thread in T3 Code: berth deletes the sandbox.
- Pinned threads and archived threads keep their sandbox asleep. berth never deletes a
  sandbox on its own, because that would delete the thread's history.

## Screens

Low fidelity: what each screen shows and does, not how it looks. The visual design comes
later and may change; the list of screens and what they need from the data model should
not.

```
┌ Sidebar ─────────┐┌ Environments ─────────────────────────────── [New environment] ┐
│ Your name        ││ Name       Repositories   Build          Threads (awake)        │
│ Environments     ││ acme-api   api, web       ready 2h ago   3 (1)      [Connect]   │
│ Credentials      ││ scratch    (none)         ready 1d ago   1 (0)      [Connect]   │
│ Settings         ││ data-jobs  jobs           failed         0          [Connect]   │
└──────────────────┘└─────────────────────────────────────────────────────────────────┘
```

| Screen       | Shows                                                                                | Does                                             |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Sign in      | Google or GitHub sign-in                                                             | Signs in, approves a CLI login code (`/device`)  |
| Environments | Name, repositories, build state, threads and how many are awake                      | Create, open, connect T3 Code                    |
| Environment  | One form (above), build status and live log, its threads with their sandbox state    | Edit (starts a build), rebuild, delete; sleep, wake or delete a thread's sandbox |
| Credentials  | Presets and status                                                                   | Add, rotate, remove                              |
| Settings     | Sandbox account, API key; for a team also members and invitations                    | Invite, remove, rotate the key                   |

Later, when a team needs them: an Activity screen (audit log) and a screen listing every
sandbox across environments.

Library: shadcn/ui on React (see [Stack](06-stack.md#web-ui)).

## Product choices that shape the data model

These are open on purpose. Each changes tables or permissions, so settle them before the
data model is final.

1. **Whose credential does a thread use?** Proposed: the thread's owner's personal credential
   wins over a shared one with the same name. Then commits and agent usage are attributed to
   the person who threads. Needs `credential.owner_user_id` nullable (null means shared).
2. **Who sees whose threads?** Proposed: threads are private to the member who started them;
   owners and admins see sandboxes (not content) on the environment page. Needs
   `thread.owner_user_id` and per-user filtering in the gateway.
3. **Are builds immutable?** Proposed: yes. A build records the settings it used; editing an
   environment makes a new build. Needs `build.settings` as a frozen copy.
4. **Branch per thread?** Proposed: T3 already has a branch picker for a new thread
   (`BranchToolbarBranchSelector.tsx`); the gateway honors what the person picks, and the
   default branch otherwise. berth adds no branch option of its own.
5. **Can a thread move to another environment or build?** Proposed: no. A thread lives and dies
   with its sandbox.
6. **Which credentials does a build use?** A build's snapshot is shared by every member of
   the environment, so whatever a build clones or writes with a personal token becomes
   readable by all of them. Proposed: in a team, builds use shared credentials only;
   personal ones reach a thread at its start and are never in a snapshot. In a personal
   organization every credential is the organization's, so this rule never blocks a solo
   user's first build.
7. **What does an organization pay for, later?** Sandbox time, builds, seats. Affects usage
   tables only when berth runs sandboxes on its own account.
