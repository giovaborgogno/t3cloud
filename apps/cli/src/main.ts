#!/usr/bin/env bun
import { accountGet, T3CloudClient, T3CloudError, ErrorCodes, errorText, operations, type Operation } from "@t3cloud/contract";
import { commandOf, inputFrom, parseArgs, printable, usageOf } from "./args.ts";
import { readSaved, writeSaved } from "./config.ts";
import { serveMcp } from "./mcp.ts";

const DEFAULT_URL = "http://localhost:8787";
const CLIENT_ID = "t3cloud-cli";

function fail(message: string, exit = 2): never {
  process.stderr.write(`t3cloud: ${message}\n`);
  process.exit(exit);
}

function help() {
  const lines = [
    "t3cloud: cloud environments for T3 Code",
    "",
    "  t3cloud login [--url <server>]     sign in with a code shown in your browser",
    "  t3cloud logout",
    "  t3cloud mcp                        serve t3cloud's tools over MCP on stdin/stdout",
    "",
    ...operations.map((op) => `  ${usageOf(op as Operation).padEnd(70)} ${op.summary}`),
    "",
    "Every command prints JSON. Options: --url <server>, --org <organization id>, --json for one-line output.",
    "Fields that take lists or objects take JSON: --repositories '[{\"url\":\"owner/name\"}]'.",
    "Auth: T3CLOUD_API_KEY, or the token `t3cloud login` saves. Server: --url, T3CLOUD_URL, or the one you logged in to.",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function login(url: string) {
  const start = await fetch(`${url}/t3cloud/auth/device/code`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: CLIENT_ID }),
  });
  if (!start.ok) fail(`the server refused to start a sign-in (HTTP ${start.status})`, 3);
  const code = (await start.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    interval: number;
    expires_in: number;
  };
  const link = new URL(code.verification_uri, url).toString();
  process.stderr.write(`Open ${link}\nand enter the code ${code.user_code}\n`);
  const deadline = Date.now() + code.expires_in * 1000;
  let interval = Math.max(1, code.interval) * 1000;
  while (Date.now() < deadline) {
    await Bun.sleep(interval);
    const response = await fetch(`${url}/t3cloud/auth/device/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code.device_code,
        client_id: CLIENT_ID,
      }),
    });
    const body = (await response.json()) as { access_token?: string; error?: string };
    if (body.access_token) {
      writeSaved({ url, token: body.access_token });
      const account = await new T3CloudClient({ baseUrl: url, bearer: body.access_token }).call(accountGet, {});
      process.stdout.write(`${JSON.stringify({ signedIn: true, url, account }, null, 2)}\n`);
      return;
    }
    if (body.error === "slow_down") interval += 5000;
    else if (body.error !== "authorization_pending") fail(`sign-in failed: ${body.error ?? response.status}`, 3);
  }
  fail("the code expired; run t3cloud login again", 3);
}

async function main(argv: string[]) {
  const parsed = parseArgs(argv);
  const [first, second] = parsed.positionals;
  const saved = readSaved();
  const url = String(parsed.flags.url ?? process.env.T3CLOUD_URL ?? saved?.url ?? DEFAULT_URL).replace(/\/+$/, "");
  if (!first || first === "help" || parsed.flags.help === true) return help();
  if (first === "login") return login(url);
  if (first === "logout") {
    if (saved) await fetch(`${saved.url}/t3cloud/auth/sign-out`, { method: "POST", headers: { authorization: `Bearer ${saved.token}` } }).catch(() => undefined);
    writeSaved(null);
    process.stdout.write(`${JSON.stringify({ signedIn: false })}\n`);
    return;
  }
  const apiKey = process.env.T3CLOUD_API_KEY;
  const bearer = apiKey ? undefined : saved?.url === url ? saved.token : undefined;
  if (!apiKey && !bearer) fail(`not signed in to ${url}. Run t3cloud login, or set T3CLOUD_API_KEY.`, 3);
  const client = new T3CloudClient({
    baseUrl: url,
    apiKey,
    bearer,
    organizationId: typeof parsed.flags.org === "string" ? parsed.flags.org : undefined,
  });
  if (first === "mcp") {
    const decoder = new TextDecoder();
    const input = (async function* () {
      for await (const chunk of Bun.stdin.stream()) yield decoder.decode(chunk, { stream: true });
    })();
    return serveMcp(client, input, (line) => process.stdout.write(`${line}\n`));
  }
  const op = operations.find((candidate) => {
    const [group, action] = commandOf(candidate as Operation);
    return group === first && action === second;
  }) as Operation | undefined;
  if (!op) fail(`unknown command: ${[first, second].filter(Boolean).join(" ")}. Run t3cloud help.`);
  const rest = { positionals: parsed.positionals.slice(2), flags: parsed.flags };
  let stdinJson: Record<string, unknown> | null = null;
  if (parsed.flags.input === "-") stdinJson = JSON.parse(await Bun.stdin.text()) as Record<string, unknown>;
  else if (typeof parsed.flags.input === "string") stdinJson = JSON.parse(await Bun.file(parsed.flags.input).text());
  let input: Record<string, unknown>;
  try {
    input = inputFrom(op, rest, stdinJson);
  } catch (error) {
    fail(`${(error as Error).message}\nusage: ${usageOf(op)}`);
  }
  const print = (value: unknown) =>
    process.stdout.write(`${parsed.flags.json === true ? JSON.stringify(value) : JSON.stringify(value, null, 2)}\n`);
  if (op.id === "builds.logs" && parsed.flags.follow === true) {
    delete input.follow;
    let after = Number(input.after ?? 0);
    for (;;) {
      const page = (await client.call(op, { ...input, after } as never)) as { lines: { text: string }[]; cursor: number; done: boolean };
      for (const line of page.lines) process.stdout.write(`${printable(line.text)}\n`);
      after = page.cursor;
      if (page.done && page.lines.length === 0) return;
      if (!page.lines.length) await Bun.sleep(1000);
    }
  }
  print(await client.call(op, input as never));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof T3CloudError) {
    process.stderr.write(`${JSON.stringify(error.toBody())}\n`);
    process.exit(ErrorCodes[error.code].exit);
  }
  process.stderr.write(`t3cloud: ${errorText(error)}\n`);
  process.exit(1);
}
