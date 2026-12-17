export interface RpcExit {
  readonly _tag: "Success" | "Failure";
  readonly value?: unknown;
  readonly cause?: ReadonlyArray<{ _tag: string; error?: { _tag?: string; message?: string }; defect?: unknown }>;
}

export interface RpcReply {
  readonly chunks: unknown[];
  readonly exit: RpcExit | null;
}

export class RawRpc {
  private next = 1;
  private readonly pending = new Map<string, { chunks: unknown[]; want: number; resolve: (reply: RpcReply) => void }>();
  readonly closed: Promise<{ code: number; reason: string }>;

  private constructor(private readonly socket: WebSocket) {
    this.closed = new Promise((resolve) => socket.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason })));
    socket.addEventListener("message", (event) => {
      const text = String(event.data);
      for (const line of text.split("\n").filter(Boolean)) this.receive(JSON.parse(line));
    });
  }

  static open(url: string, headers?: Record<string, string>) {
    return new Promise<RawRpc>((resolve, reject) => {
      const socket = new WebSocket(url, headers ? ({ headers } as never) : undefined);
      socket.addEventListener("open", () => resolve(new RawRpc(socket)), { once: true });
      socket.addEventListener("error", () => reject(new Error("socket error")), { once: true });
      socket.addEventListener("close", (event) => reject(new Error(`closed ${event.code}`)), { once: true });
    });
  }

  private receive(message: { _tag: string; requestId?: string; values?: unknown[]; exit?: RpcExit }) {
    if (!message.requestId) return;
    const entry = this.pending.get(message.requestId);
    if (!entry) return;
    if (message._tag === "Chunk") {
      entry.chunks.push(...(message.values ?? []));
      this.socket.send(JSON.stringify({ _tag: "Ack", requestId: message.requestId }));
      if (entry.chunks.length >= entry.want) {
        this.pending.delete(message.requestId);
        this.socket.send(JSON.stringify({ _tag: "Interrupt", requestId: message.requestId }));
        entry.resolve({ chunks: entry.chunks, exit: null });
      }
    } else if (message._tag === "Exit") {
      this.pending.delete(message.requestId);
      entry.resolve({ chunks: entry.chunks, exit: message.exit ?? null });
    }
  }

  call(tag: string, payload: unknown, want = 1, timeoutMs = 15_000): Promise<RpcReply> {
    const id = String(this.next++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ _tag: "Interrupt", requestId: id }));
        reject(new Error(`${tag} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        chunks: [],
        want,
        resolve: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
      });
      this.socket.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
    });
  }

  close() {
    this.socket.close();
  }
}

export function failureTag(reply: RpcReply) {
  const fail = reply.exit?.cause?.find((part) => part._tag === "Fail");
  return fail?.error?._tag ?? (reply.exit?._tag === "Failure" ? "Defect" : null);
}
