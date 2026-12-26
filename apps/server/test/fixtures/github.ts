import { createHash, generateKeyPairSync } from "node:crypto";
import * as Ops from "@t3cloud/contract";
import type { Harness, Member } from "../harness.ts";

export function mockGitHub() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const repositories = ["octo/demo", "octo/other"].map((name, i) => ({
    id: i + 41, full_name: name, clone_url: "https://github.com/" + name + ".git", default_branch: "main", private: true,
  }));
  const orgRepo = { ...repositories[1], id: 43, full_name: "team/private", clone_url: "https://github.com/team/private.git" };
  const pem = String(privateKey.export({ type: "pkcs1", format: "pem" }));
  const mock = {
    pem,
    user: { id: 23, login: "octo" },
    appLookups: 0,
    logins: 0,
    teamAccess: true,
    renewals: 0,
    revoked: false,
    challenge: "",
    tokenRequests: [] as object[],
    extra: undefined as undefined | ((url: string, input: RequestInit) => Response | null | Promise<Response | null>),
    async request(url: string, input: RequestInit) {
      const path = new URL(url).pathname;
      const body = JSON.parse(String(input.body || "{}"));
      const auth = new Headers(input.headers).get("authorization");
      if (path === "/app-manifests/registration/conversions") return Response.json({
        id: 12, client_id: "Iv1.demo", client_secret: "client-secret", slug: "t3cloud-demo", owner: mock.user,
        pem,
      });
      if (path === "/app" && auth?.startsWith("Bearer ey")) {
        mock.appLookups++;
        return Response.json({ id: 12, client_id: "Iv1.demo", slug: "t3cloud-demo", owner: mock.user });
      }
      const personal = auth === "Bearer ghu_personal" || auth === "Bearer ghu_renewed";
      if (path === "/user/installations" && personal) return Response.json({
        total_count: mock.teamAccess ? 4 : 3,
        installations: [
          { id: 27, app_id: 12, account: mock.user, html_url: "https://github.com/settings/installations/27" },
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
      if (path === "/user" && personal) return Response.json(mock.user);
      if (path === "/applications/Iv1.demo/grant" && input.method === "DELETE") {
        mock.revoked = true;
        return new Response(null, { status: 204 });
      }
      if (path === "/repos/octo/demo") return Response.json({
        full_name: "octo/demo", html_url: "https://github.com/octo/demo", ssh_url: "git@github.com:octo/demo.git",
      });
      const extra = await mock.extra?.(url, input);
      if (extra) return extra;
      if (path.startsWith("/repos/")) return new Response(null, { status: 404 });
      return new Response(null, { status: 403 });
    },
  };
  return mock;
}

export async function signInToGitHub(member: Member) {
  const auth = (input: Ops.InputOf<typeof Ops.githubAuth>) => member.client.call(Ops.githubAuth, input);
  const stateOf = (url: string) => new URL(url).searchParams.get("state")!;
  await auth({ action: "complete", state: stateOf((await auth({ action: "register" })).url!), code: "registration" });
  await auth({ action: "complete", state: stateOf((await auth({ action: "identify" })).url!), code: "sample" });
}

export async function connectGitHub(harness: Harness, member: Member) {
  const mock = mockGitHub();
  Object.assign(harness.t3cloud.fleet.github, { request: mock.request });
  await signInToGitHub(member);
  return mock;
}

export function cloneLocally(harness: Harness, pause: () => Promise<void> = async () => {}) {
  const { provider } = harness.t3cloud.services;
  const exec = provider.exec.bind(provider);
  provider.exec = async (account, ref, command, opts) => {
    const clone = /git clone -q (?:--branch \S+ )?'?(https:[^\s']+)'? '?([^\s']+)'?/.exec(command);
    if (clone) {
      await pause();
      command = `mkdir -p ${clone[2]} && cd ${clone[2]} && git init -q && git remote add origin ${clone[1]} && git config url."file:///nowhere/".insteadOf https://github.com/ && git commit --allow-empty -qm initial`;
    }
    return exec(account, ref, command, opts);
  };
}
