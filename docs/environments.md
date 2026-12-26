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
[start with the newest commits](#how-a-thread-starts). Existing threads keep their sandboxes. When a thread goes idle, t3cloud pauses
the sandbox. A thread is not idle while its agent works, or waits for subagents or a command it
runs in the background. A development server left running does not keep it awake. Its files and history are there when you resume.

A thread that needs your approval or your answer also goes idle, if no subagent is still working. T3 Code keeps
showing that it needs you, and the agent continues when you answer. This works with the providers whose
sandboxes keep their processes: E2B, Freestyle, Superserve, Luxor, Agent37, Styne, Instabox and Docker. With the others,
and while a tool outside the sandbox waits for your answer, the thread stays awake until you answer.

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

Schedule a prompt in T3 Code and t3cloud runs it, with your computer off too. Each run starts a new
thread or goes on in the same one, in the environment of the project you choose. t3cloud wakes the sandbox when it sleeps.

- A time of day is in the server's time zone. T3 Code shows which one that is. Set `TZ` on the server to change it.
- If the server was off, a time of day more than ten minutes past is skipped. An interval or a date runs once when it is back.
- You can have up to 100. Only you see them, and they stop if you leave the organization.
- Webhooks and commands before a run are not supported.
- A schedule that an agent makes with T3 Code's own tools stays in its sandbox, and doesn't run while that sandbox sleeps.
  Make it yourself in T3 Code instead.

## Phone notifications

t3cloud can notify your phone when a thread finishes, fails or needs you, with your computer off. The
notification arrives in the T3 Code app through [T3 Connect](decisions/0024-notify-phones-through-t3-connect.md).

1. Sign in to T3 Connect in T3 Code on your phone and allow notifications.
2. In t3cloud, open **Settings → Phone notifications**, enter the email of your T3 account and choose **Turn on**.
3. In T3 Code, open T3 Connect in Settings and add the machine if it shows the same code.
4. Choose **Send a test**.

T3 Connect gets the title, state and model of each thread and the name of its environment. It never
gets your messages and can't open or change anything in t3cloud. Notifications are yours alone and off until you turn them on.

**Turn off** stops them. To take t3cloud off your account too, remove it in T3 Connect.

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

## Sandbox size

Choose **Sandbox size** before building. New environments default to 4 vCPUs,
16 GB of memory and 30 GB of disk, or the nearest size your provider account allows. Some
[providers](sandbox-providers.md) don't report your plan, so there the default is what their
free plan allows and you can raise it. A large monorepo usually needs 8 vCPUs and 50 GB.

The first build for each size prepares an image in your provider account. Later builds
reuse it until its name or version changes.

## Model API keys

`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `OPENROUTER_API_KEY` saved in **Credentials** stay
on the server. Under the same names, a sandbox gets a token and the address of t3cloud, which
adds the key and passes requests on to the provider. Claude Code, Codex and OpenCode are set up for this.

- The token works only for running and listing models, and only while its sandbox runs. Code in the
  sandbox can use it to spend on your key, but can’t read the key.
- A key you replace or remove in **Credentials** changes at once in open threads that use the token.
- A build has its own token, which ends with the build. A token that a setup script writes to a file
  doesn’t work in threads.
- For your project’s own code, set the key as an environment variable of the environment. Code in the
  sandbox can read it, and it replaces the shared one.
- If you set `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` or `OPENROUTER_BASE_URL` yourself, t3cloud leaves it
  alone and the sandbox gets that provider’s real key. The same goes for OpenRouter if you set `OPENCODE_CONFIG_CONTENT`.

Sandboxes need to reach t3cloud for this. If they can’t, for example because it runs on localhost
with cloud sandboxes, they get the real keys and the build log says so. The build checks this. After you
change `T3CLOUD_URL`, build again.

Threads from before this feature keep the keys they started with. Build old environments again if
their setup script saved a key in a file.

[Personal accounts](provider-sign-in.md) don’t go through t3cloud.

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
Uninstall the app on GitHub to end its access to the repositories.

### App registration

By default, each user registers a GitHub App. The server can also use a
[shared app](railway.md#optional-one-github-app-for-everyone).
`T3CLOUD_GITHUB_APP_VISIBILITY` controls new registrations. Existing connections
keep their setting until you disconnect.

| Visibility | Where you can install the app |
| --- | --- |
| `private` (default) | Only on the account that owns it. Registration uses your personal account. To register under an organization, start in **Credentials → GitHub → Advanced**. |
| `public` | Choose a personal account or organization on GitHub at installation. Other users can see the app’s homepage URL and install it. |

For a public app, use **Add another GitHub account** in the repository picker for
additional installations. t3cloud lists only installations and repositories your
GitHub account can access.

The app requests write access to contents, pull requests, issues and Actions.
It requests read access to checks and commit statuses. It doesn’t request
permission to edit workflow files.
