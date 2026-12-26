# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

#### Working in T3 Code

- Pair a desktop, browser or phone. Start a thread with or without a project,
  attach files and choose where the agent runs. Each cloud thread gets its own sandbox.
- Clone a repository, work with GitHub issues and pull requests, or move a thread
  from a linked machine with its conversation, unpushed commits and uncommitted files.
- Use Codex or Claude Code. Configure MCP servers in T3 Code and sign in once
  for your threads.

#### Setting up a project

- Build an environment from repositories, a setup script, variables and secrets.
  Start new threads from the latest successful snapshot. Existing threads keep their files.
- Choose a sandbox provider and size per environment. Limit outbound traffic
  on providers that support it. Use the same repository in several environments.
- Ask an agent to set up the project. Review and approve changes to the
  environment in the chat.

#### Running t3cloud

- Deploy on Railway or with Docker Compose. Manage environments and threads
  from the web app, CLI, REST API or MCP server.
- Prepare a sandbox while you write. Pause idle threads, keep them awake for
  background work and reconnect to running sandboxes after a server restart.
- Give each person a separate organization. Encrypt saved credentials, secret
  variables and thread titles with its own key.
