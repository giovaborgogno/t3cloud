import { createHash } from "node:crypto";

export function startMcpOAuth() {
  const clients = new Set<string>();
  const codes = new Map<string, { challenge: string; client: string; redirect: string }>();
  const refreshTokens = new Set<string>();
  const state = { lifetime: 3600, refreshes: 0, issued: 0, refuse: false, down: false };
  const tokens = () => {
    const refresh = `refresh-secret-${++state.issued}`;
    refreshTokens.add(refresh);
    return Response.json({ access_token: `access-token-${state.issued}`, refresh_token: refresh, expires_in: state.lifetime, token_type: "Bearer" });
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      const issuer = url.origin;
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
        return Response.json({ resource: `${issuer}/mcp`, authorization_servers: [issuer], scopes_supported: ["read"] });
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, registration_endpoint: `${issuer}/register`,
          token_endpoint_auth_methods_supported: ["none"], authorization_response_iss_parameter_supported: true,
        });
      if (url.pathname === "/register") {
        const id = `client-${clients.size + 1}`;
        clients.add(id);
        return Response.json({ client_id: id }, { status: 201 });
      }
      if (url.pathname === "/token") {
        if (state.down) return new Response("down", { status: 503 });
        const form = new URLSearchParams(await request.text());
        if (form.get("grant_type") === "refresh_token") {
          if (state.refuse || !refreshTokens.delete(form.get("refresh_token") ?? "")) return Response.json({ error: "invalid_grant" }, { status: 400 });
          state.refreshes++;
          return tokens();
        }
        const code = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (!code || code.challenge !== challenge || code.client !== form.get("client_id") || code.redirect !== form.get("redirect_uri"))
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        return tokens();
      }
      if (url.pathname === "/mcp") return new Response(null, { status: 401 });
      return new Response(null, { status: 404 });
    },
  });
  const keyed = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status: 404 }) });
  const origin = `http://127.0.0.1:${server.port}`;
  return {
    state,
    url: `${origin}/mcp`,
    plainUrl: `http://127.0.0.1:${keyed.port}/mcp`,
    approve(authorizationUrl: string) {
      const asked = new URL(authorizationUrl).searchParams;
      const code = crypto.randomUUID();
      codes.set(code, { challenge: asked.get("code_challenge")!, client: asked.get("client_id")!, redirect: asked.get("redirect_uri")! });
      return `${asked.get("redirect_uri")}?code=${code}&state=${asked.get("state")}&iss=${encodeURIComponent(origin)}`;
    },
    stop: () => Promise.all([server.stop(true), keyed.stop(true)]),
  };
}
