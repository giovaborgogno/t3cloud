import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ProviderModel } from "@t3cloud/db/schema";
import { T3CloudError } from "@t3cloud/contract";

export type Lease = { accessToken: string; chatgptAccountId: string; chatgptPlanType: string; expiresAt: number };
type Result = { phase: "succeeded"; credential: string; lease?: Lease; models?: ProviderModel[] } | { phase: "failed"; message: string };
type Status = { phase: "starting" | "verifying" } | { phase: "waiting"; url: string; deviceCode?: string } | Result;
const codexPrefix = "codex-file-v1:";
export const claudePrefix = "claude-file-v1:";
export type ClaudeLogin = { accessToken: string; refreshToken: string; expiresAt: number; scopes: string[] };
const genericError = "Could not complete sign-in. Check your account settings and try again.";

export class ProviderLogin {
  private status: Status = { phase: "starting" };
  private readonly completion = Promise.withResolvers<Result>();
  private readonly home = mkdtempSync(join(tmpdir(), "t3cloud-login-"));
  private readonly env = {
    HOME: this.home,
    CLAUDE_CONFIG_DIR: join(this.home, ".claude"),
    CODEX_HOME: join(this.home, ".codex"),
    PATH: process.env.PATH,
    BROWSER: "true",
    TERM: "xterm-256color",
    NO_COLOR: "1",
  };
  private timer?: ReturnType<typeof setTimeout>;
  private stop?: () => void;
  private submit?: (code: string) => void;
  readonly expiresAt = Date.now() + 480_000;

  constructor(provider: "claudeAgent" | "codex", saved?: string, refresh = true) {
    try {
      this.deadline(saved ? 35_000 : 25_000, "The provider took too long to respond. Try again.");
      if (provider === "claudeAgent") this.claude(saved);
      else this.codex(saved, refresh);
    } catch {
      this.fail("Could not start the provider CLI. Check that it is installed on the t3cloud server.");
    }
  }

  get state() {
    return this.status;
  }

  get result() {
    return this.completion.promise;
  }

  private deadline(ms: number, message: string) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fail(message), ms);
  }

  private finish(result: Result) {
    if (this.status.phase === "succeeded" || this.status.phase === "failed") return;
    this.status = result;
    clearTimeout(this.timer);
    this.stop?.();
    this.submit = undefined;
    this.stop = undefined;
    rmSync(this.home, { recursive: true, force: true });
    this.completion.resolve(result);
  }

  private fail(message = genericError) {
    this.finish({ phase: "failed", message });
  }

  cancel() {
    this.fail("Sign-in cancelled.");
  }

  private waiting(link: string, deviceCode?: string) {
    const url = URL.parse(link);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.port ||
      (deviceCode !== undefined
        ? !["auth.openai.com", "chatgpt.com"].includes(url.hostname) || !/^[A-Za-z0-9-]{4,32}$/.test(deviceCode)
        : url.hostname !== "claude.ai" || url.pathname !== "/oauth/authorize")) return this.fail();
    this.status = { phase: "waiting", url: url.href, ...(deviceCode ? { deviceCode } : {}) };
    this.deadline(this.expiresAt - Date.now(), "Sign-in expired. Start again.");
  }

  complete(code: string | undefined) {
    if (!this.submit || this.status.phase !== "waiting" || !code ||
        !/^[a-zA-Z0-9._~#%+=/-]{1,4096}$/.test(code) || code.includes("sk-"))
      throw new T3CloudError("invalid_input", "Enter the one-time code from Claude.");
    this.status = { phase: "verifying" };
    this.deadline(30_000, "Claude did not confirm the code within 30 seconds. Start again with a new code.");
    this.submit(code);
  }

  private claude(saved: string | undefined) {
    const command = ["claude", "auth", "login"];
    const env = { ...this.env, PATH: this.claudePath() };
    const finish = () => {
      try {
        this.finish({ phase: "succeeded", credential: claudePrefix + this.claudeCredential() });
      } catch {
        this.fail();
      }
    };
    if (saved) {
      const { refreshToken, scopes } = JSON.parse(saved.slice(claudePrefix.length)) as ClaudeLogin;
      const child = Bun.spawn(command, {
        env: { ...env, CLAUDE_CODE_OAUTH_REFRESH_TOKEN: refreshToken, CLAUDE_CODE_OAUTH_SCOPES: scopes.join(" ") },
        cwd: this.home, stdin: "ignore", stdout: "ignore", stderr: "ignore",
        onExit: (_, code) => code === 0 ? finish() : this.fail(),
      });
      this.stop = () => child.kill("SIGKILL");
      return;
    }
    let output = "";
    const decoder = new TextDecoder();
    const child = Bun.spawn([...command, "--claudeai"], {
      env,
      cwd: this.home,
      onExit: (_, code) => {
        if (this.status.phase !== "verifying") return this.fail();
        if (code === 0) return finish();
        this.fail("Claude could not verify the code. Restart sign-in and paste the complete new code from Claude.");
      },
      terminal: {
        cols: 2048,
        rows: 40,
        data: (_, bytes) => {
          if (this.status.phase !== "starting") return;
          output = (output + decoder.decode(bytes, { stream: true })).slice(-65536);
          const link = output.match(/https:\/\/claude\.ai\/oauth\/authorize[^\s\x00-\x1f]+(?=[\s\x00-\x1f])/u);
          if (link) this.waiting(link[0]);
        },
      },
    });
    this.stop = () => {
      child.kill("SIGKILL");
      child.terminal?.close();
    };
    this.submit = (code) => {
      child.terminal!.write(code);
      setTimeout(() => {
        if (this.status.phase === "verifying") child.terminal!.write("\r");
      }, 150);
    };
  }

  private claudePath() {
    if (process.platform !== "darwin") return this.env.PATH;
    const bin = join(this.home, "bin");
    mkdirSync(bin, { mode: 0o700 });
    writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 36\n", { mode: 0o700 });
    return bin + ":" + this.env.PATH;
  }

  private claudeCredential() {
    const file = readFileSync(join(this.env.CLAUDE_CONFIG_DIR, ".credentials.json"), "utf8");
    const login = JSON.parse(file).claudeAiOauth as ClaudeLogin;
    if (!login.accessToken || !login.refreshToken || !Number.isFinite(login.expiresAt) || !Array.isArray(login.scopes))
      throw new Error("Claude saved an incomplete login.");
    return JSON.stringify(login);
  }

  private codex(saved: string | undefined, refresh: boolean) {
    const path = join(this.env.CODEX_HOME, "auth.json");
    mkdirSync(this.env.CODEX_HOME, { mode: 0o700 });
    if (saved) writeFileSync(path, saved.slice(codexPrefix.length), { mode: 0o600 });
    const child = spawn("codex", ["app-server", "-c", 'cli_auth_credentials_store="file"'], {
      cwd: this.home, env: this.env, stdio: ["pipe", "pipe", "ignore"],
    });
    const send = (id: number | undefined, method: string, params: object) =>
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    const lines = createInterface({ input: child.stdout });
    this.stop = () => {
      lines.close();
      child.kill("SIGKILL");
    };
    child.on("error", () => this.fail("Could not start Codex. Check that it is installed on the t3cloud server."));
    child.stdin.on("error", () => this.fail());
    child.on("close", () => this.fail());
    let loginId: string | undefined;
    let verified: Extract<Result, { phase: "succeeded" }> | undefined;
    const models: ProviderModel[] = [];
    const finishCatalog = () => {
      if (verified) this.finish({ ...verified, models });
    };
    lines.on("line", (line) => {
      try {
        const { id, method, result, params, error } = JSON.parse(line);
        if (id === 4 && verified) {
          if (Array.isArray(result?.data)) {
            for (const model of result.data) {
              if (!model?.model?.trim() || model.hidden) continue;
              models.push({
                slug: model.model, name: model.displayName?.trim() || model.model,
                isCustom: false, isDefault: Boolean(model.isDefault), capabilities: null,
              });
            }
            if (result.nextCursor) {
              send(4, "model/list", { cursor: result.nextCursor });
              return;
            }
          }
          return finishCatalog();
        }
        if (error) return this.fail();
        if (id === 1) {
          send(undefined, "initialized", {});
          if (saved) send(3, "account/read", { refreshToken: refresh });
          else send(2, "account/login/start", { type: "chatgptDeviceCode" });
        } else if (id === 2) {
          if (result.type !== "chatgptDeviceCode" || !result.loginId || !result.userCode) return this.fail();
          loginId = result.loginId;
          this.waiting(result.verificationUrl, result.userCode);
        } else if (method === "account/login/completed" && loginId && params.loginId === loginId) {
          if (!params.success) return this.fail();
          this.status = { phase: "verifying" };
          this.deadline(30_000, "ChatGPT did not confirm the sign-in. Try again.");
          send(3, "account/read", { refreshToken: false });
        } else if (id === 3) {
          if (result.account?.type !== "chatgpt") return this.fail();
          const auth = readFileSync(path, "utf8");
          const { access_token: accessToken, account_id: chatgptAccountId } = JSON.parse(auth).tokens;
          if (!accessToken || !chatgptAccountId) return this.fail();
          const { exp } = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString());
          const lease = { accessToken, chatgptAccountId, chatgptPlanType: result.account.planType, expiresAt: exp * 1000 };
          verified = { phase: "succeeded", credential: codexPrefix + auth, lease };
          clearTimeout(this.timer);
          this.timer = setTimeout(finishCatalog, 3000);
          send(4, "model/list", {});
        }
      } catch {
        this.fail();
      }
    });
    send(1, "initialize", { clientInfo: { name: "t3cloud", version: "1" }, capabilities: { experimentalApi: true } });
  }
}
