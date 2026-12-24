const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_LINK_CALL_BYTES = 8 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export async function readCapped(source: Request | Response, limit: number) {
  const reader = source.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Bun.concatArrayBuffers(chunks);
}

export async function withinBodyLimit(request: Request, limit = MAX_BODY_BYTES): Promise<Request | null> {
  if (request.method === "GET" || request.method === "HEAD") return request;
  const declared = request.headers.get("content-length");
  if (declared !== null) return Number(declared) <= limit ? request : null;
  if (!request.headers.has("transfer-encoding")) return request;
  const body = await readCapped(request, limit);
  return body && new Request(request.url, { method: request.method, headers: request.headers, body });
}
