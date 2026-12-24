#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const tokens = JSON.parse(readFileSync(new URL("./tokens", import.meta.url), "utf8"));
const normalize = (raw) => raw.replace(/^(?:https:\/\/)?github\.com\//i, "").replace(/\.git$/i, "").toLowerCase();
const args = process.argv.slice(2);
if (process.argv[1].endsWith("/credential")) {
  if (args[0] === "get") {
    const input = Object.fromEntries(readFileSync(0, "utf8").split("\n").map((line) => [line.split("=")[0], line.slice(line.indexOf("=") + 1)]));
    const token = tokens["*"] ?? tokens[normalize(input.path ?? "")];
    if (input.protocol === "https" && input.host === "github.com" && typeof token === "string")
      process.stdout.write("username=x-access-token\npassword=" + token + "\n");
  }
} else {
  const token = tokens["*"];
  if (typeof token !== "string") {
    console.error("Connect your GitHub account in t3cloud.");
    process.exit(1);
  }
  const reentered = process.env.T3CLOUD_GH_SHIM === "1";
  const child = spawn((!reentered && process.env.T3CLOUD_GH) || "/usr/bin/gh", args, {
    stdio: "inherit", env: { ...process.env, GH_TOKEN: token, GH_HOST: "github.com", T3CLOUD_GH_SHIM: "1" },
  });
  child.on("error", () => {
    console.error("GitHub CLI is missing. Rebuild this environment with the latest t3cloud template.");
    process.exitCode = 1;
  });
  child.on("exit", (code) => { process.exitCode = code ?? 1; });
}
