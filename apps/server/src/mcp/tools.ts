import { inputSchemaOf, operations, type AnyOperation, type McpHints } from "@t3cloud/contract";
import type { Handlers } from "../api/handlers.ts";
import { decodeJsonInput, runOperation } from "../api/router.ts";
import type { Actor } from "../core/services.ts";

export type AskPerson = (message: string) => Promise<string>;
export type ToolOperation = AnyOperation & { readonly mcp: McpHints };

export interface Tool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: Record<string, boolean>;
}

export interface ToolSet {
  readonly instructions: string;
  readonly tools: readonly Tool[];
  readonly asks: (name: string) => boolean;
  readonly call: (name: string, input: unknown, ask: AskPerson | null) => Promise<unknown>;
}

const toolOperations = new Map(
  operations.filter((op: AnyOperation): op is ToolOperation => op.mcp !== false).map((op) => [op.id.replace(".", "_"), op]),
);

const tools = Array.from(toolOperations, ([name, op]): Tool => {
  const { $schema: _, ...inputSchema } = inputSchemaOf(op.input);
  return {
    name, title: op.summary, description: op.description, inputSchema,
    annotations: {
      readOnlyHint: op.mcp.readOnly ?? false,
      destructiveHint: op.mcp.destructive ?? false,
      idempotentHint: op.mcp.idempotent ?? false,
      openWorldHint: false,
    },
  };
});

export const INSTRUCTIONS = "t3cloud runs T3 Code threads in cloud sandboxes. Environments are recipes (repositories, setup script, variables, network, providers); a build turns one into a snapshot; each thread gets its own sandbox from the latest ready build. Read an environment before you change it: a setup script or list you send replaces the one there.";

export const hasTool = (name: string) => toolOperations.has(name);

export function toolSet(instructions: string, asks: (op: ToolOperation) => boolean, run: (op: ToolOperation, input: Record<string, unknown>, ask: AskPerson | null) => Promise<unknown>): ToolSet {
  return {
    instructions,
    tools,
    asks: (name) => asks(toolOperations.get(name)!),
    call: async (name, input, ask) => {
      const op = toolOperations.get(name)!;
      return run(op, decodeJsonInput(op, input) as Record<string, unknown>, ask);
    },
  };
}

export const personTools = (handlers: Handlers, actor: Actor) =>
  toolSet(INSTRUCTIONS, () => false, (op, input) => runOperation(handlers, op, actor, input));
