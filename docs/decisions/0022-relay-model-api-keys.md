# 22. Relay requests that use shared model API keys

Accepted.

## Context

Each sandbox used to receive the organization’s model API keys as environment
variables. A dependency, setup script or agent could copy a key and use it
elsewhere until someone revoked it.

## Decision

Relay requests for Anthropic, OpenAI and OpenRouter through
`/t3cloud/models/<provider>`. Give the sandbox a signed token in place of the
shared keys and set the agents’ base URLs.

- A token identifies one organization and one sandbox. The relay checks the
  sandbox’s state and looks up the requested provider’s current key on each
  request. This avoids storing a separate token record.
- The relay accepts only specific model endpoints at fixed upstream addresses.
  It replaces client credentials, streams responses and keeps keys, tokens and
  request bodies out of logs.
- A build has its own token. A copy in the snapshot won’t work in a thread.
- Environment variables override shared credentials. A custom base URL bypasses
  the relay for that provider. Personal accounts use their own credentials.

The agents read different settings.

- Claude Code and OpenCode read `ANTHROPIC_BASE_URL`. Claude Code adds `/v1`
  and OpenCode doesn’t, so the relay accepts both paths.
- Codex ignores `OPENAI_BASE_URL` and its app server ignores `OPENAI_API_KEY`.
  A launcher configures a provider with the relay URL and disables WebSockets.
  It leaves an existing Codex login or provider configuration alone.
- OpenCode has no variable for OpenRouter’s address. Set it in
  `OPENCODE_CONFIG_CONTENT` unless the user already supplied that variable.
- T3 Code treats `ANTHROPIC_BASE_URL` as a custom endpoint and hides the
  personal Claude account. When one is connected, a launcher sets the URL
  only when Claude uses the relay token.

The build checks whether it can reach t3cloud before running project code.
If it can, threads from that snapshot use the relay even during an outage.
Otherwise a thread checks again. A failed check sends the actual keys to the
sandbox. Trusting a second check after a successful build check would let
code in the snapshot fake an outage to obtain the keys.

We considered asking each sandbox provider to add keys at the network layer.
Only some providers support that. Requiring the relay would prevent cloud
sandboxes from using shared model keys with a server on localhost.

## Consequences

- Code with the token can spend on the organization’s saved model keys while
  the sandbox runs. The token stops working during sleep and works again on wake.
- Relayed requests depend on t3cloud. The relay accepts requests up to 50 MiB
  and allows up to an hour for a response. A proxy can time out sooner.
- A model request alone won’t keep a thread awake.
- New API paths stay blocked until the relay explicitly allows them.
