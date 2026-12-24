# 2. t3cloud's own operation layer on Effect Schema

Accepted.

## Context

The UI, the CLI, `t3cloud mcp` and outside agents all call the same operations. Effect 4's
`HttpApi`, `cli` and `McpServer` could generate each client, and oRPC was the alternative.

## Decision

Each operation is a plain object in `packages/contract/src/operations.ts`: id, summary,
description, method, path, input and output schemas (Effect Schema), permission, CLI
arguments and MCP hints. One generic router serves them all at `/t3cloud/v1`;
`T3CloudClient.call(op, input)` is the SDK; the CLI and the MCP server walk the same list;
`scripts/generate.ts` writes the catalog and OpenAPI. Errors are one body,
`{error: {code, message, retryable}}`, with one exit code per code.

## Consequences

- Adding an operation is one entry and one handler; every client gets it at once.
- The router owns validation (`onExcessProperty: "error"`), so no handler sees unknown
  fields.
- t3cloud does not follow Effect's `HttpApi` as it changes, and has to keep its few hundred
  lines of router and client itself.
