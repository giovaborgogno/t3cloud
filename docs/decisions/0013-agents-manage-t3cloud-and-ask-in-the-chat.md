# 13. Agents manage t3cloud over MCP, and those in threads ask in the chat

Accepted.

## Context

Setting up an environment by hand means guessing what a project needs. The agent working on it
finds out: a missing package, a version, a host that is blocked. It had no way to
keep that for the next thread.

`t3cloud mcp` ran on the person's machine and needed an API key. Putting the same key in a sandbox
would let any code there, including code an agent was tricked into running, delete every environment
or read every thread of that person.

## Decision

The server answers MCP at `/t3cloud/mcp` and the local `t3cloud mcp` is gone. `/mcp` belongs
to T3's own links. Every agent gets the same tools, generated from the operations:

- A *person's agent* signs in through the browser with OAuth, which creates an API key with the
  client's name, or sends an API key. The key shows up in **Settings** and deleting it disconnects
  the agent. Its own client decides what to ask.
- A *thread's agent* gets a token that names the thread, works only on this endpoint and ends with the
  thread. Tools that only read run at once. The others wait for the person's approval in the chat.

The server asks with an MCP elicitation, which T3 shows as an approval card. The client's answer is
not enough, because code in the sandbox can send it too. The gateway carries the person's click, so it
matches the click to the card's text, and the change runs only if both say yes.

T3 accepts elicitations by itself for Codex with full access, and some clients have none. Then nothing
runs, and the agent has to show the person the same text. The gateway reads their next
answer and counts it only if that text was in the chat. It approves one call with that exact input.

The text is written by the server from the current state, never by the agent. If the state changed
by the time the person answers, nothing runs.

Secrets don't go through the agent. T3's private card leaves the value in a file in the sandbox, the
agent sends the path, and the server reads it after the approval.

## Consequences

- Whoever controls a sandbox can read what its owner can read through these tools, across their
  organization: names, setup scripts, build logs and plain variables. They never get the values of secrets.
- They can also ask for any change. T3 runs in the sandbox, so someone who takes over T3 itself could show the
  person a different text from the one they approve.
- Approvals are kept in memory. A restart makes the agent ask again.
- Claude in a supervised mode asks twice: once to use the tool and once for the change.
- Sandboxes that can't reach the server's address, such as a cloud sandbox and a server on localhost, don't get the tools.
