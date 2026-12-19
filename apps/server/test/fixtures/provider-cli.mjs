#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";

const provider = basename(process.argv[1]);
const token = "sk-ant-oat01-" + "m".repeat(64);
let external = false;
let externalLogin;
const saved = () => provider === "codex" && existsSync(join(process.env.HOME, ".codex", "auth.json"));
const signedIn = () => saved() || external || (provider === "claude" && process.env.CLAUDE_CODE_OAUTH_TOKEN === token);
const credentials = (seconds) => {
  const dir = join(process.env.HOME, ".codex");
  mkdirSync(dir, { recursive: true });
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + seconds })).toString("base64url");
  const tokens = { access_token: "mock." + payload + ".fake", account_id: "one", refresh_token: "private-refresh" };
  writeFileSync(join(dir, "auth.json"), JSON.stringify({ tokens }));
};
const send = (value) => console.log(JSON.stringify(value));
const args = process.argv.slice(2);
if (args[0] === "setup-token") {
  if (!process.stdin.isTTY) process.exit(1);
  console.log("https://claude.ai/oauth/authorize?state=test");
  createInterface({ input: process.stdin }).once("line", (code) => {
    if (code === "rejected#code") {
      console.log("OAuth error: That code wasn't accepted. Press Enter to retry");
      setInterval(() => {}, 1000);
      return;
    }
    if (code !== "one-time#code") process.exit(1);
    console.log(token);
    process.exit(0);
  });
} else if (args.includes("--help")) {
  console.log("Usage");
} else if (args.includes("--version")) {
  console.log(provider === "codex" ? "codex-cli 0.178.0" : "2.1.352 (Claude Code)");
} else if (args[0] === "auth" && args[1] === "status") {
  send({ loggedIn: signedIn(), authMethod: signedIn() ? "claude.ai" : "none" });
} else {
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params, request, request_id, result } = JSON.parse(line);
    if (id === "refresh-access" && externalLogin) {
      if (result?.chatgptAccountId !== "one" || !result.accessToken.startsWith("mock.") || result.refreshToken) process.exit(1);
      external = true;
      return send({ id: externalLogin, result: { type: "chatgptAuthTokens" } });
    }
    if (request) {
      const account = signedIn() ? { tokenSource: "oauth", subscriptionType: "pro" } : { tokenSource: "none", apiProvider: "firstParty" };
      const response = request.subtype === "initialize"
        ? { account, commands: [], agents: [], models: [], output_style: "default", available_output_styles: ["default"] }
        : { effective: {}, sources: [] };
      send({ type: "control_response", response: { subtype: "success", request_id, response } });
      return;
    }
    if (id === undefined) return;
    switch (method) {
      case "initialize":
        return send({ id, result: { userAgent: "codex/0.178.0", codexHome: process.env.HOME, platformFamily: "unix", platformOs: "linux" } });
      case "account/login/start":
        if (params.type === "chatgptAuthTokens") {
          if (params.chatgptAccountId !== "one" || !params.accessToken.startsWith("mock.")) process.exit(1);
          externalLogin = id;
          return send({ id: "refresh-access", method: "account/chatgptAuthTokens/refresh", params: { previousAccountId: "one" } });
        }
        if (params.type !== "chatgptDeviceCode") process.exit(1);
        send({ id, result: { type: "chatgptDeviceCode", loginId: "test", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" } });
        setTimeout(() => {
          credentials(60);
          send({ method: "account/login/completed", params: { loginId: "test", success: true, error: null } });
        }, 1500);
        return;
      case "account/read":
        if (params?.refreshToken && saved()) {
          credentials(3600);
          appendFileSync(join(dirname(process.argv[1]), "renewals"), "1");
        }
        return send({ id, result: { account: signedIn() ? { type: "chatgpt", email: "test@example.com", planType: "pro" } : null, requiresOpenaiAuth: true } });
      case "account/login/cancel":
        return send({ id, result: { status: "canceled" } });
      case "skills/list":
        return send({ id, result: { data: [] } });
      case "model/list":
        writeFileSync(join(process.env.HOME, "models_cache.json"), JSON.stringify({ fetched_at: new Date().toISOString() }));
        return send({ id, result: { data: signedIn() ? [{
          id: "gpt-5", model: "gpt-5", displayName: "Personal model", description: "Test model",
          hidden: false, isDefault: true, supportedReasoningEfforts: [], defaultReasoningEffort: "medium",
          inputModalities: ["text"], supportsPersonality: false, upgrade: null, availabilityNux: null,
        }] : [], nextCursor: null } });
      default:
        send({ id, error: { code: -32601, message: "Unsupported" } });
    }
  });
}
