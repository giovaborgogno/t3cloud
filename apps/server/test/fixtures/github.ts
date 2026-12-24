import { createHash, generateKeyPairSync } from "node:crypto";

export function mockGitHub() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const user = { id: 23, login: "octo" };
  const repositories = ["octo/demo", "octo/other"].map((name, i) => ({
    id: i + 41, full_name: name, clone_url: "https://github.com/" + name + ".git", default_branch: "main", private: true,
  }));
  const orgRepo = { ...repositories[1], id: 43, full_name: "team/private", clone_url: "https://github.com/team/private.git" };
  const pem = String(privateKey.export({ type: "pkcs1", format: "pem" }));
  const mock = {
    pem,
    appLookups: 0,
    logins: 0,
    teamAccess: true,
    renewals: 0,
    revoked: false,
    challenge: "",
    tokenRequests: [] as object[],
    async request(url: string, input: RequestInit) {
      const path = new URL(url).pathname;
      const body = JSON.parse(String(input.body || "{}"));
      const auth = new Headers(input.headers).get("authorization");
      if (path === "/app-manifests/registration/conversions") return Response.json({
        id: 12, client_id: "Iv1.demo", client_secret: "client-secret", slug: "t3cloud-demo", owner: user,
        pem,
      });
      if (path === "/app" && auth?.startsWith("Bearer ey")) {
        mock.appLookups++;
        return Response.json({ id: 12, client_id: "Iv1.demo", slug: "t3cloud-demo", owner: user });
      }
      const personal = auth === "Bearer ghu_personal" || auth === "Bearer ghu_renewed";
      if (path === "/user/installations" && personal) return Response.json({
        total_count: mock.teamAccess ? 4 : 3,
        installations: [
          { id: 27, app_id: 12, account: user, html_url: "https://github.com/settings/installations/27" },
          ...(mock.teamAccess ? [{ id: 28, app_id: 12, account: { id: 77, login: "team" } }] : []),
          { id: 29, app_id: 90 },
          { id: 30, app_id: 12, suspended_at: "yesterday" },
        ],
      });
      if (path === "/user/installations/28/repositories" && personal && mock.teamAccess)
        return Response.json({ total_count: 1, repositories: [orgRepo] });
      if (path === "/app/installations/28/access_tokens") {
        mock.tokenRequests.push(body);
        return Response.json({ token: "ghs_team" });
      }
      if (path === "/app/installations/27/access_tokens") {
        mock.tokenRequests.push(body);
        return Response.json({ token: "ghs_read" });
      }
      if (path === "/user/installations/27/repositories" && personal)
        return Response.json({ total_count: repositories.length, repositories });
      if (path === "/login/oauth/access_token" && body.client_secret === "client-secret") {
        if (body.grant_type === "refresh_token" && body.refresh_token === "ghr_personal") {
          mock.renewals++;
          return Response.json({ access_token: "ghu_renewed", refresh_token: "ghr_new", expires_in: 28_800 });
        }
        mock.challenge = createHash("sha256").update(body.code_verifier).digest("base64url");
        if (body.repository_id) return new Response(null, { status: 400 });
        mock.logins++;
        return Response.json({ access_token: "ghu_personal", refresh_token: "ghr_personal", expires_in: 300 });
      }
      if (path === "/user" && personal) return Response.json(user);
      if (path === "/applications/Iv1.demo/grant" && input.method === "DELETE") {
        mock.revoked = true;
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 403 });
    },
  };
  return mock;
}
