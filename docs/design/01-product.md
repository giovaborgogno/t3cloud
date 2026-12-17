# Product

## Concepts

| Concept         | What it is                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| Organization    | The tenant. Everyone gets a personal one at sign-up; a team is one with more members. Optional to see.        |
| Member          | A person in an organization, with a role: owner, admin or member.                                             |
| Environment     | A recipe for sandboxes: repositories (zero or more), network, setup script, variables, secrets, providers.    |
| Build           | One run of an environment's recipe that ends in a snapshot. Threads start from the latest good build.           |
| Thread          | A conversation with an agent in T3 Code. Each thread has its own sandbox, started from a build.               |
| Sandbox         | A micro-VM at the sandbox provider (E2B first). It sleeps when idle and keeps its disk.                       |
| Credential      | A login for agents and git (Claude, OpenAI, GitHub, anything else). Write-only.                               |
| Connection      | A person's pairing of one T3 Code app with berth.                                                             |
| Sandbox account | The provider account sandboxes run on: the organization's own E2B key, later berth's.                         |

A person working alone needs only three of these: environment, thread and credential. The
UI shows a build as an environment's state and a sandbox as a thread's state, and hides
organizations and members until a team exists.

berth appears in T3 Code as one environment (a machine, in T3's words), paired once per
device. Each berth environment's repositories appear as projects in it, and threads are
T3's threads.

```
T3 Code app
└── berth                               ← one host, paired once
    ├── project "acme-api / api"        ← environment acme-api, repository 1
    │   ├── thread "fix login"          ← sandbox A
    │   └── thread "add billing"        ← sandbox B
    ├── project "acme-api / web"        ← environment acme-api, repository 2
    │   └── thread "new navbar"         ← sandbox C (has both repositories on disk)
    └── project "default"               ← environment with no repositories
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
   called `default` with no repositories.
2. Add one agent credential (a Claude subscription token or an OpenAI key, for example).
3. Connect T3 Code, once per device: one button that opens T3's hosted pairing page for
   berth (`app.t3.codes/pair`). `default` shows up in T3 Code as a project, and a T3 thread started with no project runs in it.
4. Start a thread. The first build needs a sandbox account, so berth asks for the E2B key
   there if it does not have it, with one sentence on why. On a self-hosted berth the key
   is a deployment variable and this step does not exist.
5. Add repositories when you want them: a GitHub token, then an environment with repos.

The same steps work from the CLI (`berth login`, `berth env create`, `berth connect`) and
from an agent through MCP.

### Create or edit an environment

One form, only the name is required. Name and repositories sit on top; every other section
is one row with a one-line summary ("Full internet", "Not set", "4 variables, 1 secret")
that opens its own panel, so a new environment is a name and a click.

1. **Name.**
2. **Repositories**, zero or more. "Add" lists the repositories the GitHub token can read,
   with search; a pasted git URL works too. Each is cloned on its default branch into a
   folder named after it.
3. **Network.** Full internet (default) or Limited: one host per line, `*.example.com` for
   subdomains, and an "Allow package managers" box (on) that adds npm, PyPI and the other
   common registries. Limited always lets through what berth itself needs: the enabled
   providers' APIs and the repositories' git host. There is no "no internet" option,
   because an agent with no route to its model can't work.
4. **Setup script.** Bash, up to 64 KB, typed or uploaded. The panel says when it runs (once
   per build, in the folder that holds the repositories, as root like other cloud
   environments), that its result is kept for every new thread, and that it can read the
   variables and secrets. Threads run as an ordinary user with passwordless `sudo`.
5. **Variables**, one list as in Vercel. Each row is a name, a value and a Secret switch.
   Pasting `.env` text adds one row per line, and a choice above them marks the pasted rows
   as variables or secrets; any row can be switched after. A variable's value stays visible;
   a secret's is encrypted, can be replaced and is never shown again, so turning a secret
   back into a variable asks for its value again.
6. **Agent providers**: which ones the environment offers and their settings. A first
   version; this panel needs a proper design later.
7. **Sandbox size**: vCPUs, memory and free disk for every thread's sandbox, 2 vCPUs, 4 GB
   and 10 GB by default, picked from what the organization's E2B team may run: vCPUs first,
   then the memory that goes with them, then disk. E2B's API key cannot read the team's
   limits directly, so berth asks E2B for an impossible template size and reads the limit
   from the refusal, which E2B gives before it builds anything. E2B fixes the size in the
   template, so berth builds one template per size in the person's E2B team, once.
8. Save. A build starts. Its status and live log show on the environment's page; when it
   ends, new threads use it.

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
│ Credentials      ││ default    (none)         ready 1d ago   1 (0)      [Connect]   │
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

Proposed, and settled before the data model is final:

1. **Are builds immutable?** Yes. A build records the settings it used; editing an
   environment makes a new build. Needs `build.settings` as a frozen copy.
2. **Which branch does a thread start on?** T3 already has a branch picker for a new thread
   (`BranchToolbarBranchSelector.tsx`); the gateway honors what the person picks, and the
   default branch otherwise. berth adds no branch option of its own.
3. **Can a thread move to another environment or build?** No. A thread lives and dies with
   its sandbox.

When teams come (phase 3), three more: whose credential a thread uses (the starter's
personal one over a shared one), who sees whose threads (private to the starter), and which
credentials a build uses (shared only, since every member can read a snapshot). Each adds a
column then (`credential.owner_user_id`), not now. Billing waits for
berth running sandboxes on its own account.
