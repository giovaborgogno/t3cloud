import { BerthError, inputSchemaOf, operations, type BerthClient, type Operation } from "@berth/contract";

const PROTOCOL = "2025-06-18";
const SUPPORTED_PROTOCOLS = [PROTOCOL, "2025-03-26", "2024-11-05"];

export function mcpTools() {
  return operations
    .filter((op) => op.mcp !== false)
    .map((op) => {
      const hints = op.mcp === false ? {} : op.mcp;
      return {
        op: op as Operation,
        tool: {
          name: op.id.replace(".", "_"),
          title: op.summary,
          description: op.description,
          inputSchema: (({ $schema, ...rest }) => (void $schema, rest))(inputSchemaOf(op.input) as Record<string, unknown>),
          annotations: {
            readOnlyHint: hints.readOnly ?? false,
            destructiveHint: hints.destructive ?? false,
            idempotentHint: hints.idempotent ?? false,
            openWorldHint: false,
          },
        },
      };
    });
}

export async function handleMcp(client: BerthClient, message: { id?: string | number; method: string; params?: Record<string, unknown> }) {
  const tools = mcpTools();
  switch (message.method) {
    case "initialize":
      return {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(String(message.params?.protocolVersion)) ? String(message.params?.protocolVersion) : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "t3cloud", version: "2.0.0" },
        instructions:
          "t3cloud runs T3 Code threads in cloud sandboxes. Environments are recipes (repositories, setup script, variables, network, providers); a build turns one into a snapshot; each thread gets its own sandbox from the latest ready build.",
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools: tools.map((entry) => entry.tool) };
    case "tools/call": {
      const name = String(message.params?.name ?? "");
      const found = tools.find((entry) => entry.tool.name === name);
      if (!found) throw Object.assign(new Error(`unknown tool ${name}`), { code: -32602 });
      try {
        const result = await client.call(found.op, (message.params?.arguments ?? {}) as never);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          structuredContent: Array.isArray(result) ? { items: result } : (result as Record<string, unknown>),
        };
      } catch (error) {
        const text = error instanceof BerthError ? `${error.code}: ${error.message}` : String(error);
        return { content: [{ type: "text", text }], isError: true };
      }
    }
    default:
      throw Object.assign(new Error(`method not found: ${message.method}`), { code: -32601 });
  }
}

export async function serveMcp(client: BerthClient, input: AsyncIterable<string>, write: (line: string) => void) {
  let buffer = "";
  for await (const chunk of input) {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;
      let message: { id?: string | number; method?: string; params?: Record<string, unknown> };
      try {
        message = JSON.parse(line);
      } catch {
        write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
        continue;
      }
      if (message.id === undefined || !message.method) continue;
      try {
        const result = await handleMcp(client, message as { id: string | number; method: string });
        write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      } catch (error) {
        const code = (error as { code?: number }).code ?? -32603;
        write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code, message: (error as Error).message } }));
      }
    }
  }
}
