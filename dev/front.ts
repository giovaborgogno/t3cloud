const upstreamHttp = process.env.BERTH_DEV_HTTP ?? "http://127.0.0.1:43921";
const hubSocket = process.env.BERTH_DEV_HUB ?? "ws://127.0.0.1:43918/ws";
const port = Number(process.env.BERTH_DEV_PORT ?? "43919");

Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      const upgraded = server.upgrade(request, {
        data: { query: url.search, pending: [] as unknown[] },
      });
      return upgraded ? undefined : new Response("upgrade failed", { status: 400 });
    }
    const headers = new Headers(request.headers);
    headers.set("host", new URL(upstreamHttp).host);
    const response = await fetch(upstreamHttp + url.pathname + url.search, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
    });
    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete("content-encoding");
    responseHeaders.delete("content-length");
    return new Response(response.body, { status: response.status, headers: responseHeaders });
  },
  websocket: {
    open(socket: any) {
      const hub = new WebSocket(hubSocket + socket.data.query);
      hub.binaryType = "arraybuffer";
      socket.data.hub = hub;
      hub.onopen = () => {
        for (const message of socket.data.pending) hub.send(message);
        socket.data.pending = null;
      };
      hub.onmessage = (event) => socket.send(event.data as any);
      hub.onclose = () => socket.close();
    },
    message(socket: any, message) {
      if (socket.data.pending) socket.data.pending.push(message);
      else socket.data.hub.send(message);
    },
    close(socket: any) {
      socket.data.hub?.close();
    },
  },
});
console.log(`[front] http://127.0.0.1:${port}`);
