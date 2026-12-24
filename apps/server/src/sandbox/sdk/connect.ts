import { isJsonObject, text, type JsonValue } from "./json.ts";

export type ConnectFrame =
  | { readonly kind: "message"; readonly message: JsonValue }
  | { readonly kind: "end"; readonly error: string | null };

export class ConnectStreamBroken extends Error {}

const HEADER_BYTES = 5;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const COMPRESSED = 0x01;
const END_OF_STREAM = 0x02;

export function connectEnvelope(message: JsonValue) {
  const payload = new TextEncoder().encode(JSON.stringify(message));
  const out = new Uint8Array(HEADER_BYTES + payload.byteLength);
  new DataView(out.buffer).setUint32(1, payload.byteLength);
  out.set(payload, HEADER_BYTES);
  return out;
}

export async function* connectFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<ConnectFrame, void, undefined> {
  const reader = body.getReader();
  let chunks: Uint8Array[] = [];
  let buffered = 0;
  const take = async (size: number) => {
    while (buffered < size) {
      const { done, value } = await reader.read();
      if (done) return null;
      chunks.push(value);
      buffered += value.byteLength;
    }
    const [first] = chunks;
    const all = chunks.length === 1 && first ? Buffer.from(first.buffer, first.byteOffset, first.byteLength) : Buffer.concat(chunks, buffered);
    chunks = [all.subarray(size)];
    buffered -= size;
    return all.subarray(0, size);
  };
  try {
    for (;;) {
      const header = await take(HEADER_BYTES);
      if (!header) throw new ConnectStreamBroken("the stream ended early");
      const flags = header.readUInt8(0);
      const size = header.readUInt32BE(1);
      if (flags & COMPRESSED || flags & ~END_OF_STREAM) throw new ConnectStreamBroken("the stream has a frame t3cloud can't read");
      if (size > MAX_FRAME_BYTES) throw new ConnectStreamBroken("the stream has a frame that is too large");
      const payload = await take(size);
      if (!payload) throw new ConnectStreamBroken("the stream ended early");
      let message: JsonValue;
      try {
        message = JSON.parse(payload.toString("utf8")) as JsonValue;
      } catch {
        throw new ConnectStreamBroken("the stream has a frame that is not JSON");
      }
      if (flags & END_OF_STREAM) {
        const error = isJsonObject(message) && isJsonObject(message.error) ? (text(message.error.code) ?? "unknown") : null;
        yield { kind: "end", error };
        return;
      }
      yield { kind: "message", message };
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
