import { errorText, T3CloudError } from "@t3cloud/contract";
import { hasTool, type AskPerson, type ToolSet } from "./tools.ts";

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SESSION_HEADER = "mcp-session-id";
const CAN_ASK = "asks.";
const KEEP_ALIVE_MS = 10_000;
const NO_FIELDS = { type: "object", properties: {} };

interface Message {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: Record<string, unknown>;
  readonly result?: { readonly action?: unknown };
}

type Send = (message: object) => void;

const reply = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
const resultOf = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const failureOf = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

function takesForms(capabilities: unknown) {
  const { elicitation } = (capabilities ?? {}) as { elicitation?: Record<string, unknown> };
  return Boolean(elicitation) && ("form" in elicitation! || !("url" in elicitation!));
}

async function callTool(toolSet: ToolSet, name: string, input: unknown, ask: AskPerson | null) {
  try {
    const result = await toolSet.call(name, input, ask);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: Array.isArray(result) ? { items: result } : result,
    };
  } catch (error) {
    const known = error instanceof T3CloudError;
    if (!known) console.error("[t3cloud] an MCP call failed", name, error);
    return { content: [{ type: "text", text: known ? `${error.code}: ${errorText(error)}` : "internal: Something went wrong on the server." }], isError: true };
  }
}

function eventStream(closed: AbortSignal, run: (send: Send, closed: AbortSignal) => Promise<void>) {
  const encoder = new TextEncoder();
  const cancelled = new AbortController();
  const over = AbortSignal.any([closed, cancelled.signal]);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        if (!over.aborted) controller.enqueue(encoder.encode(text));
      };
      const keepAlive = setInterval(() => write(": waiting\n\n"), KEEP_ALIVE_MS);
      void run((message) => write(`event: message\ndata: ${JSON.stringify(message)}\n\n`), over).finally(() => {
        clearInterval(keepAlive);
        if (!over.aborted) controller.close();
      });
    },
    cancel: () => cancelled.abort(),
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

export class McpProtocol {
  private readonly waiting = new Map<string, { readonly caller: string; readonly answer: (action: string) => void }>();

  constructor(private readonly version: string) {}

  private asker(caller: string, send: Send, closed: AbortSignal): AskPerson {
    return (message) => new Promise((resolve) => {
      const id = crypto.randomUUID();
      const answer = (action: string) => {
        this.waiting.delete(id);
        closed.removeEventListener("abort", leave);
        resolve(action);
      };
      const leave = () => answer("cancel");
      this.waiting.set(id, { caller, answer });
      closed.addEventListener("abort", leave);
      if (closed.aborted) leave();
      else send({ jsonrpc: "2.0", id, method: "elicitation/create", params: { message, requestedSchema: NO_FIELDS } });
    });
  }

  private answered(caller: string, { id, result }: Message) {
    const question = typeof id === "string" ? this.waiting.get(id) : undefined;
    if (question?.caller === caller) question.answer(typeof result?.action === "string" ? result.action : "cancel");
    return new Response(null, { status: 202 });
  }

  async handle(request: Request, caller: string, toolSet: ToolSet): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const message = (await request.json().catch(() => null)) as Message | null;
    if (!message || typeof message !== "object" || Array.isArray(message) || (message.method !== undefined && typeof message.method !== "string"))
      return reply(failureOf(null, -32600, "Send one JSON-RPC message."), {}, 400);
    const { id, method, params = {} } = message;
    if (method === undefined) return this.answered(caller, message);
    if (id === undefined) return new Response(null, { status: 202 });
    switch (method) {
      case "initialize": {
        const asked = String(params.protocolVersion);
        return reply(resultOf(id, {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "t3cloud", version: this.version },
          instructions: toolSet.instructions,
        }), takesForms(params.capabilities) ? { [SESSION_HEADER]: `${CAN_ASK}${crypto.randomUUID()}` } : {});
      }
      case "ping":
        return reply(resultOf(id, {}));
      case "tools/list":
        return reply(resultOf(id, { tools: toolSet.tools }));
      case "tools/call": {
        const name = String(params.name ?? "");
        if (!hasTool(name)) return reply(failureOf(id, -32602, `unknown tool ${name}`));
        const input = params.arguments ?? {};
        if (!toolSet.asks(name) || !request.headers.get(SESSION_HEADER)?.startsWith(CAN_ASK))
          return reply(resultOf(id, await callTool(toolSet, name, input, null)));
        return eventStream(request.signal, async (send, closed) =>
          send(resultOf(id, await callTool(toolSet, name, input, this.asker(caller, send, closed)))));
      }
      default:
        return reply(failureOf(id, -32601, `method not found: ${method}`));
    }
  }
}
