import type { ModelOrigins } from "../../src/relay/providers.ts";

export interface Relayed {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  aborted: boolean;
}

type StreamEvent = { type: string } & Record<string, unknown>;

const events = (list: readonly StreamEvent[]) => list.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
const stream = (body: BodyInit) => new Response(body, { headers: { "content-type": "text/event-stream", "set-cookie": "edge=1", connection: "x-hop", "x-hop": "1", "request-id": "req_1" } });

export const ANSWER = "relayed-answer";

const claudeAnswer = events([
  { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ANSWER } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
  { type: "message_stop" },
]);

const message = { type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text: ANSWER, annotations: [] }] };
const openaiAnswer = events([
  { type: "response.created", response: { id: "r1", object: "response", status: "in_progress", output: [] } },
  { type: "response.output_item.added", output_index: 0, item: { ...message, content: [] } },
  { type: "response.output_text.delta", item_id: "m1", output_index: 0, content_index: 0, delta: ANSWER },
  { type: "response.output_item.done", output_index: 0, item: message },
  { type: "response.completed", response: {
    id: "r1", object: "response", status: "completed", output: [message],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
  } },
]);

const chatChunk = (delta: object, finish: string | null) =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const chatAnswer = `${chatChunk({ role: "assistant", content: ANSWER }, null)}${chatChunk({}, "stop")}data: [DONE]\n\n`;

export function modelUpstream() {
  const requests: Relayed[] = [];
  const paused = new Map<string, () => void>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const body = await request.text();
      const seen: Relayed = { method: request.method, path: url.pathname + url.search, headers: Object.fromEntries(request.headers), body, aborted: false };
      requests.push(seen);
      request.signal.addEventListener("abort", () => (seen.aborted = true));
      const scenario = /"scenario":"([\w-]+)"/.exec(body)?.[1];
      const key = request.headers.get("x-api-key") ?? request.headers.get("authorization")?.replace("Bearer ", "") ?? "";
      if (scenario === "paused")
        return stream(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: first\n\n"));
            paused.set(/"id":"([\w-]+)"/.exec(body)![1]!, () => {
              controller.enqueue(new TextEncoder().encode("data: second\n\n"));
              controller.close();
            });
          },
        }));
      if (scenario === "bad-key") return Response.json({ error: { message: `Incorrect API key provided: ${key.slice(0, 8)}****${key.slice(-4)}` } }, { status: 401 });
      if (scenario === "overloaded") return Response.json({ error: { message: `slow down, ${key}` } }, { status: 429, headers: { "retry-after": "7", "x-echo": key } });
      if (scenario === "redirect") return new Response(null, { status: 307, headers: { location: "https://elsewhere.example/" } });
      if (url.pathname.endsWith("/models")) return Response.json({ object: "list", data: [{ id: "m", object: "model" }] });
      if (url.pathname.endsWith("/messages/count_tokens")) return Response.json({ input_tokens: 1 });
      if (url.pathname.endsWith("/messages")) return stream(claudeAnswer);
      if (url.pathname.endsWith("/responses")) return stream(openaiAnswer);
      if (url.pathname.endsWith("/chat/completions")) return stream(chatAnswer);
      return Response.json({ error: { message: "not found" } }, { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  return {
    origins: { anthropic: `${origin}/anthropic`, openai: `${origin}/openai`, openrouter: `${origin}/openrouter` } satisfies ModelOrigins,
    requests,
    resume: (id: string) => paused.get(id)?.(),
    stop: () => server.stop(true),
  };
}
