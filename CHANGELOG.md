# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-26

### Added

#### Working in T3 Code

- Pair a desktop, browser or phone with your own t3cloud server. Start a thread
  with or without a project and attach files. Each cloud thread gets its own sandbox.
  It stays in the sidebar while its sandbox starts.
- Move a thread from a linked machine with its conversation, unpushed commits
  and uncommitted changes.
- Clone repositories and work with GitHub issues, pull requests and Actions.
  GitHub Apps registered by t3cloud request permission to push workflow changes.
- Use Codex or Claude Code. Configure MCP servers in T3 Code and sign in once
  for your threads.

#### Running tasks while you’re away

- Schedule a prompt to run once, at intervals or at a time of day. Start a
  new thread each time or keep working in one thread.
- Get a phone notification through T3 Connect when an agent finishes, fails
  or needs your input.
- Read saved conversations while sandboxes sleep or after a provider removes
  one. Loading images or older pages still requires the sandbox.
- Idle sandboxes sleep automatically. t3cloud keeps threads awake for background
  work and reconnects to running sandboxes after a server restart. A server that
  restarts first finishes the threads it is starting.
- When a thread's agents run out of memory, one of their commands is killed
  instead of every agent stalling.
- A sandbox a provider was still making when t3cloud restarted, or made without
  answering, is found and removed.

#### Setting up environments

- Build a snapshot from repositories, a setup script, variables and secrets.
  New threads use the latest successful build. Existing threads keep their files.
- Ask an agent to set up the project and approve environment changes in the chat.
- Choose a provider and size for each environment. Nine providers have passed
  the live test and five are experimental. Limit outbound traffic where supported.
- Run t3os on Instabox, so each agent gets its own screen with Chrome.
- Start preparing a sandbox as you type. Turn this off to avoid paying for
  unused sandboxes.

#### Tracking usage

- See monthly sandbox hours and estimated costs by provider, environment and
  thread. Set your own hourly rates.
- Limit how many sandboxes run at once. Set a monthly hours limit or a budget
  in USD. Limits apply when sandboxes start or wake. Agents already working can
  exceed the budget.

#### Hosting t3cloud

- Deploy on Railway or with Docker Compose and automatic HTTPS for your domain.
  Manage environments and threads from the web app, CLI, REST API or MCP server.
- Download CLI binaries for Linux, macOS and Windows with SHA-256 checksums
  and build provenance.
- Give each person a separate organization. Encrypt saved credentials, secret
  variables, conversations and scheduled prompts with that organization’s key.
- Relay requests to Anthropic, OpenAI and OpenRouter so sandboxes can use
  shared API keys without receiving them. A custom endpoint or an unreachable
  server can give the sandbox the key directly.
