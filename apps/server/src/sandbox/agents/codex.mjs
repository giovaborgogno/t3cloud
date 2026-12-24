import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const login = randomUUID();
const credentials = () => {
  const { accessToken, chatgptAccountId, chatgptPlanType, expiresAt } = JSON.parse(readFileSync(new URL("./lease", import.meta.url)));
  if (expiresAt <= Date.now()) throw new Error("Codex sign-in expired. Reconnect in t3cloud.");
  return { accessToken, chatgptAccountId, chatgptPlanType };
};
const [binary, ...args] = process.argv.slice(2);
const child = spawn(binary, args, { stdio: ["pipe", "pipe", "inherit"] });
const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
const queued = [];
let ready = false;
const release = () => {
  ready = true;
  for (const request of queued.splice(0)) send(request);
};
let initializing = false;
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") {
    request.params.capabilities = { ...request.params.capabilities, experimentalApi: true };
    send(request);
  } else if (request.method === "initialized" && !initializing) {
    initializing = true;
    send(request);
    try {
      send({ id: login, method: "account/login/start", params: { type: "chatgptAuthTokens", ...credentials() } });
    } catch (error) {
      console.error(error.message);
      release();
    }
  } else if (ready) send(request);
  else queued.push(request);
});
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === login) {
    if (message.error) {
      child.kill();
      process.exit(1);
    }
    release();
  } else if (message.method === "account/chatgptAuthTokens/refresh") {
    let next;
    try {
      next = credentials();
    } catch (error) {
      send({ id: message.id, error: { code: -32000, message: error.message } });
      return;
    }
    if (message.params?.previousAccountId && message.params.previousAccountId !== next.chatgptAccountId)
      send({ id: message.id, error: { code: -32000, message: "Account changed" } });
    else send({ id: message.id, result: next });
  } else process.stdout.write(line + "\n");
});
input.on("close", () => child.stdin.end());
child.on("close", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
