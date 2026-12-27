# Environments

t3cloud creates `default` when you register. The first build starts when a
[sandbox provider](sandbox-providers.md) key is available. You can resume setup at `/onboarding`.

Choose **Configure environment** to add repositories and a setup script. You can
also set environment variables and secrets, choose providers and restrict outbound
traffic. A host allowlist includes the enabled providers’ API hosts and repository
hosts automatically. Package registry access is optional. Not every
[provider](sandbox-providers.md) can restrict outbound traffic.

Click **Save and rebuild**. t3cloud clones the repositories and runs the setup script.
It saves the result as a snapshot. New threads use the latest successful build and
[start with the newest commits](#how-a-thread-starts). Existing threads keep their sandboxes.

With no repositories, the environment appears in T3 Code as one project with an
empty Git repository. With repositories, each gets its own project. Choose
**New environment** to add another environment on the same T3 Code connection.

Use the pencil beside the name to rename an environment without rebuilding it.
You can’t delete the initial environment. The name `default` still refers to it
after you rename it.

## How a thread starts

When you open a new thread’s message box or type in it, t3cloud starts preparing a sandbox, so
it can be ready when you send. It prepares one per person and removes it after five minutes
if you don’t send anything. Your sandbox provider bills that time.
[`T3CLOUD_PREWARM=0`](configuration.md#server-variables) turns this off.

Each new thread fetches its branches and moves them to the newest commit. A repository set to a
commit or a tag stays there. So does one whose files the setup script changed in a way
that conflicts with the new commits, or whose host doesn’t answer. The thread then starts from the build.

New commits can need new dependencies, which come from the setup script. When a thread finds
new commits and the last build is more than a day old, t3cloud builds the environment
again in the background. An environment nobody uses isn’t rebuilt.

## Sleep and wake

t3cloud pauses idle sandboxes. A thread stays awake while its agent works or
waits for a subagent or a background command. Leaving a development server
running doesn’t keep the sandbox awake.

On [providers that keep processes during sleep](reference/sandbox-providers.md),
a thread can sleep while it waits for your approval or answer. Answering wakes
it. A running subagent or a request from an external tool keeps it awake.

You can read a [saved conversation](decisions/0020-keep-conversations-on-the-server.md)
without waking the sandbox. Sending a message, opening a file or loading an
image or an older page wakes it. If there’s no saved copy, opening the thread
also wakes it.

If the provider removes the sandbox, you can still read the last saved copy.
You’ll need a new thread to keep working. Deleting the thread in t3cloud
deletes its saved conversation too.

## Work with it from T3 Code

- **Run on**: a local project and an environment with the same repository appear as one
  project in T3 Code. Choose where each thread runs below the message box.
  If several environments have that repository, the oldest one joins the local project.
  The others are projects of their own, under the environment’s name.
- **Clone**: choose t3cloud when you clone a repository in T3 Code. t3cloud creates an
  environment for it and starts the first build. You can configure it here afterwards.
  With a `GITHUB_TOKEN` in **Credentials**, clone from hosts other than github.com by
  creating the environment here, because its build offers them that token.
- **Pull requests and issues**: T3 Code lists those of your environments’ GitHub
  repositories. It reads and changes them as you, through [GitHub access](#github-access) or, without
  it, the `GITHUB_TOKEN` in **Credentials**.

## Scheduled tasks

In T3 Code, choose a project on t3cloud and schedule a prompt. Run it once,
at an interval or at a time of day. You can start a new thread each time or
reuse one. t3cloud starts or wakes the sandbox even when your computer is off.
[Sandbox limits](usage.md#limits) still apply.

- Times of day use the server’s time zone. Set [`TZ`](configuration.md#server-variables)
  to change it. t3cloud skips a fixed time of day missed by more than ten minutes.
  After downtime, overdue intervals and one-time tasks run once.
- A run has ten minutes to start. Once the sandbox accepts the prompt,
  the agent can keep working past that limit.
- If a previous message from the task is still queued, t3cloud skips the next
  run. Deleting a thread removes tasks that send messages to it.
- You can have up to 100 scheduled tasks. Only you see them. t3cloud disables
  a task if you’re no longer a member when it runs.
- t3cloud doesn’t support webhooks or commands that run before the prompt.

Create the task yourself in T3 Code if it needs to run while the sandbox
sleeps. An agent’s `schedule_task` tool creates a task inside the sandbox.
It runs only while the sandbox is awake.

## Phone notifications

Get a notification in T3 Code when an agent finishes, fails or needs your input.
Notifications are off by default. Each person sets them up separately.

1. On your phone, sign in to T3 Connect in T3 Code and allow notifications.
2. In t3cloud, open **Settings → Phone notifications**. Enter your T3 account
   email and choose **Turn on**.
3. In T3 Code, open **Settings → T3 Connect**. Add the machine only if the
   code matches the one in t3cloud.
4. Return to t3cloud and choose **Send a test**.

[T3 Connect](decisions/0024-notify-phones-through-t3-connect.md) receives the
thread ID, title, status, model, environment name and time. Notifications
omit message text, but a title can reveal what you asked. This connection
doesn’t give T3 Connect access to your server.

Choose **Turn off** to stop notifications. To remove the machine from your
T3 account too, remove it in T3 Connect.

## Link another machine

A machine that runs T3 Code can move threads to t3cloud and delegate work to it.

1. Connect T3 Code to t3cloud, if you haven’t yet.
2. In T3 Code, open **Settings → Environments** and press **+** on your machine in the map.
   In the list view it is **Linked environments → Link**. Choose t3cloud.
3. In t3cloud, open **Settings → Pair another device** and choose **Copy pairing link**.
   Paste it as the pairing code, choose the access and link.

To move a thread, choose **Continue on another machine** in its menu. Its conversation,
unpushed commits and uncommitted files arrive in a new sandbox. An environment must have
the same repository, and t3cloud must be able to fetch the commits the work builds on.

With less than full access, the machine can only change threads it started here. A
read-only link changes nothing. Links end after 30 days without use, or when you revoke
them in **Settings → T3 Code connections**.

Some things don’t work over a link yet:

- moving a thread from t3cloud to another machine
- moving a thread that has no project, changes a submodule or needs more than 50 MB
- attaching files to a delegated task

Other agents can’t link. They can use t3cloud’s [MCP server](development.md#cli-and-mcp).

## Let an agent set it up

Add a repository, wait for the first build and choose **Set up with your agent**. t3cloud
starts a thread where your agent installs what the project needs, runs its checks and
writes the setup script.

Agents in any thread can do the same. They have the tools of t3cloud’s
[MCP server](development.md#cli-and-mcp), so you can ask one to add something to the
environment, create another environment or rebuild one.

Agents in threads can read without asking. Before they change anything, T3 Code shows you what
changes in the chat and you approve or decline it there. Codex with full access skips that card, so it asks
you with a message or a question instead. Start your answer with “yes” to approve. New threads use the new build; open threads
keep theirs.

When a secret is missing, the agent asks for it with T3 Code’s private card. Its value goes
from the sandbox to t3cloud without passing through the agent’s messages.

Sandboxes need to reach t3cloud for this. If it runs on localhost with cloud sandboxes, the
agent doesn’t get these tools.

## Sandbox provider

An environment runs at your default [sandbox provider](sandbox-providers.md). Choose another one
you have a key for in **Sandbox provider**. The next build runs there, and so do the threads
that start from it. Threads you already have stay where they are.

## System

**System** chooses what each sandbox runs:

- **Linux** has a shell and the agents. It is the default.
- **t3os** is [t3os](https://github.com/pingdotgg/t3os), Ubuntu set up for agents. Each agent gets
  its own screen with a mouse, a keyboard and Chrome, so several can use apps at once without
  getting in each other’s way.

Only [Instabox](sandbox-providers.md) offers t3os for now. Its template is an unofficial build, so
Instabox decides which version of t3os you get and what comes installed. t3cloud adds its own
versions of T3 Code, Claude Code, Codex and OpenCode.

Ask the agent to open the app and try it. It sees the screen through its `desktop` tools and can put
pictures in its answer. T3 Code doesn’t show the screen itself. To watch it, open the machine’s
**Computer** tab in the Instabox dashboard, click **t3os** and pick the screen; the agent tells you
which one is its own. A screen and its apps close when the agent’s session ends.

Changing the system builds the environment again; threads you already have keep theirs.

From the command line:

```sh
bun run t3cloud environments update my-app --system t3os
```

## Sandbox size

Choose **Sandbox size** before building. New environments default to 4 vCPUs,
16 GB of memory and 30 GB of disk, or the nearest size your provider account allows. Some
[providers](sandbox-providers.md) don't report your plan, so there the default is what their
free plan allows and you can raise it. A large monorepo usually needs 8 vCPUs and 50 GB.

The first build for each system and size prepares an image in your provider account. Later builds
reuse it until its name or version changes.

## Model API keys

Save `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `OPENROUTER_API_KEY` in
**Credentials**. By default, t3cloud keeps these keys on the server and
relays model requests from Claude Code, Codex and OpenCode.

The sandbox gets a token in place of the key. Anyone with that token can
use the organization’s saved model keys through the relay while the sandbox runs.
You pay for those requests. Replacing or removing a key affects the next
request, even in an open thread. Each build gets a separate token that stops
working when the build ends.

**When the sandbox gets the actual key**

- A variable in the environment overrides a shared credential with the same
  name. Builds and threads can read the value you set there.
- Setting `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` or `OPENROUTER_BASE_URL`
  bypasses the relay for that provider. Setting `OPENCODE_CONFIG_CONTENT`
  also bypasses it for OpenRouter.
- If a build can’t reach t3cloud, it receives the keys directly and logs a
  warning. This happens with cloud sandboxes when t3cloud runs on localhost.
  A thread from that build checks again and gets the keys if it still can’t
  reach the server. After a successful build check, a temporary outage blocks
  relayed requests.

Rebuild after changing [`T3CLOUD_URL`](configuration.md#server-variables).
Existing sandboxes keep any keys they received. If a setup script saved a
key in the snapshot, remove that step, replace the key and rebuild.

[Personal account](provider-sign-in.md) sign-ins use separate credentials.
Their model requests go directly to the provider.

## MCP servers

In T3 Code, open **Settings → Tools**, choose your t3cloud connection and click
**Add server**. Your threads in every environment get it. Open threads pick up changes
at their next message.

- **Command** servers run inside the sandbox. Install what they need in the setup script.
- **URL** servers can use a key in a header or a browser sign-in. To sign in, click
  **Sign in**, approve access, then paste the address of the page your browser opens.
  You sign in once for all threads.

t3cloud encrypts the keys and sign-ins. Sandboxes receive the keys and short-lived
access tokens; refresh tokens stay on the server. Code in a sandbox can read what the
sandbox receives.

If the environment restricts outbound traffic, add the server’s host to the allowlist.

## GitHub access

Set [`T3CLOUD_URL`](configuration.md#server-variables) to the origin you use in your
browser. Choose **Connect GitHub** during setup or in **Credentials**. Install the
GitHub App on the repositories you want to share and authorize your GitHub account.

Each new thread can access every repository available to both your account and the
app, even in an empty environment. Code in the sandbox can read your short-lived
user token. Only grant access to repositories you trust.

In the environment, **Add from GitHub** selects what to clone on **Save and rebuild**.
The app issues read-only build tokens for those repositories. A manual `GITHUB_TOKEN`
saved in **Credentials** can still reach builds if the app supplies no token.
Only run setup scripts you trust.

New threads use the app’s user token in place of manual GitHub tokens. Git uses
your login and GitHub noreply address for commits. Pushes and pull requests use
your GitHub identity, as do issues and Actions. Your permissions and branch rules
still apply.

Sandbox images include the GitHub CLI. Local sandboxes use `gh` from your `PATH`.
Run `gh` in the repository directory or specify the repository with `-R owner/repo`.

To change access, open **Credentials → GitHub → Manage access on GitHub**.
**Disconnect** removes the saved connection and tries to revoke your grant.
Your threads lose GitHub until you connect again, then threads that had it get it
back. If you connect another GitHub account, their commits use that account from then
on, unless you set your own Git email in the thread.
Uninstall the app on GitHub to end its access to the repositories.

### App registration

By default, each user registers a GitHub App. The server can also use a
[shared app](railway.md#optional-one-github-app-for-everyone).
`T3CLOUD_GITHUB_APP_VISIBILITY` controls new registrations. Existing connections
keep their setting until you disconnect. To move from a private app to a public
one, disconnect, connect again and delete the old app on GitHub.

| Visibility | Where you can install the app |
| --- | --- |
| `public` (default) | Choose a personal account or organization on GitHub at installation. Other users can see the app’s homepage URL and install it, but that gives them no access to your repositories. |
| `private` | Only on the account that owns it. Registration uses your personal account. To register under an organization, start in **Credentials → GitHub → Advanced**. |

With a public app, choose **Add another account or organization** in the repository
picker to install it on each account you need. t3cloud lists only installations and
repositories your GitHub account can access.

New GitHub Apps that t3cloud registers request read and write access to
Contents, Pull requests, Issues, Actions and Workflows. They request read
access to Checks and Commit statuses, and to the organization’s Members, which
is how GitHub names a team asked to review a pull request.

With [**Workflows** write access](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app),
code in a thread can use your token to push changes to `.github/workflows/`.
Anyone who can run code in that thread could then read the Actions secrets
available to the changed workflow.

If agents don’t need to edit workflows, set **Workflows** to **No access** on the app.
[Protect branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
to require review before merging changes. A workflow can still run on another
branch. Keep sensitive secrets in a [GitHub environment with required reviewers](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
so a job needs approval to read them.

**Apps registered before this release keep their old permissions.** If GitHub refuses a push that
changes `.github/workflows/`, the app owner can open the app’s settings on
GitHub and set **Repository permissions → Workflows** to **Read and write**.
[Approve the change on each installation](https://docs.github.com/en/apps/maintaining-github-apps/modifying-a-github-app-registration)
before trying the push again. Without **Organization permissions → Members** set to
**Read-only**, pull requests open but leave out the teams asked to review them.

t3cloud deliberately leaves out **Administration**. The app gives agents no
permission to change repository settings, collaborators or branch rules, or
to delete the repository.
