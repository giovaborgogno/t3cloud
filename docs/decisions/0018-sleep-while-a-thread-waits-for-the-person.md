# 18. Sleep while a thread waits for the person

Accepted.

## Context

When an agent asks for an approval or an answer, T3 Code keeps its run open. t3cloud took that for
work, so the sandbox stayed awake, and paid for, until the person answered, which can take a night.

Where sleep keeps memory, the agent sleeps with its question open. A real Claude session was frozen
with its outside connections closed, and it went on after the answer. Where sleep keeps only
files, the open run is lost and so is the question.

## Decision

A run that waits for the person does not keep a thread awake when all of this is true:

- The provider's sleep keeps memory.
- The request blocks the run. An agent keeps working past a question that does not.
- No subagent is running. T3 Code shows the request even while one works.
- The answer stays inside the sandbox. An MCP server that asks for something holds a connection
  from outside, t3cloud's own approvals included, and that connection would not outlive the sleep.

t3cloud stores the request's id, kind and time, never its text, so the sleeping thread
still shows that it needs the person.

## Consequences

- A command the agent left in the background stops with the sandbox and goes on when it wakes.
- Answering wakes the sandbox first, so the agent takes a few seconds more to react.
- A subagent that asks for something keeps its parent's sandbox awake until it gets an answer.
