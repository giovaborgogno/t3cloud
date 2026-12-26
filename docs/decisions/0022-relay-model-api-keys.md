# 22. Model API keys stay on the server

Accepted.

## Context

Every sandbox got the organization's model API keys as environment variables. Any code there could read
them and send them elsewhere: a dependency, a setup script, an agent that was tricked. A copied key
works from anywhere until someone replaces it.

## Decision

The server relays model requests at `/t3cloud/models/<provider>`, for Anthropic, OpenAI and OpenRouter.
A sandbox gets a token in place of each key, and the base URLs that its agents read.

- **The token** is signed, names one organization and one sandbox, and is not stored. Each request
  checks that the sandbox is running and that the organization still has the key. No other API takes it.
- **The relay** has fixed upstreams and a short list of paths: inference and listing models. It drops the
  client's credentials, streams answers and never logs keys, tokens or bodies.
- **Builds** get a token too. It ends with the build, before anyone can start a thread from the snapshot.
- **Variables of an environment** are for the project's own code, so they stay as they are and win.
- **Personal accounts** stay as they are.

The agents differ in what they read:

- Claude Code and OpenCode read `ANTHROPIC_BASE_URL`. Claude Code adds `/v1` and OpenCode doesn't, so the relay takes both.
- Codex ignores `OPENAI_BASE_URL`, and its app-server ignores `OPENAI_API_KEY`. A launcher passes it a
  model provider with the relay's address. That provider has no WebSockets, which the relay doesn't
  carry. The launcher does nothing when Codex has a login or a provider of its own.
- OpenCode has no variable for OpenRouter's address, so it gets `OPENCODE_CONFIG_CONTENT`.
- T3 Code reads `ANTHROPIC_BASE_URL` as a custom endpoint and stops showing the Claude account. With a
  personal Claude account the variable is left out, and a launcher sets it only when Claude uses the token.

A sandbox that can't reach the server gets the real keys, as before. The build checks this before
any of the project's code runs, and threads follow it. Otherwise code in the snapshot could pretend the
server is out of reach to get the keys.

We considered:

- **The sandbox provider's network adding the key.** It needs nothing from our server, but only some
  providers can do it.
- **Refusing to start without the relay.** Safer, but a server on localhost would have no agents.
- **Storing random tokens.** It needs a table and a cleanup, and the sandbox's row already says when a token ends.

## Consequences

- Code in a sandbox can still spend on the key while the sandbox runs. It can't take the key with it.
- Model traffic of these threads goes through the server. If the server is down, their agents stop.
- An answer can take up to an hour and a request can have up to 50 MB. A proxy in front of the server can cut a
  silent answer earlier.
- Relay requests don't count as activity, so they don't keep a finished thread awake.
- What a CLI starts to need at a new path is refused until someone adds it.
