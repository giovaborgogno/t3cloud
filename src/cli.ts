import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const dir = process.env.BERTH_DIR ?? join(homedir(), ".berth");
const port = Number(process.env.BERTH_PORT ?? "43918");
const host = process.env.BERTH_HOST ?? "127.0.0.1";
const adminTokenPath = join(dir, "admin.token");
const [command = "help", ...rest] = process.argv.slice(2);

function flag(name: string) {
  const index = rest.indexOf(`--${name}`);
  return index === -1 ? undefined : rest[index + 1];
}

function flags(name: string) {
  return rest.flatMap((value, index) => (value === `--${name}` ? [rest[index + 1] ?? ""] : []));
}

function variables() {
  const vars: Record<string, string> = {};
  for (const pair of flags("env")) {
    const at = pair.indexOf("=");
    if (at < 1) throw new Error(`--env takes NAME=value, got "${pair}"`);
    vars[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return vars;
}

function secrets() {
  return flags("secret").map((spec) => {
    const [, env, host, header] = /^([A-Za-z_][A-Za-z0-9_]*)@([^:]+)(?::(.+))?$/.exec(spec) ?? [];
    if (!env || !host) throw new Error(`--secret takes NAME@host or NAME@host:Header, got "${spec}"`);
    const value = process.env[env];
    if (!value) throw new Error(`--secret ${env}: set ${env} in this shell first`);
    return { env, value, host, header };
  });
}

function sandboxEnv() {
  const names = (
    process.env.BERTH_SANDBOX_ENV ??
    "ANTHROPIC_API_KEY,CLAUDE_CODE_OAUTH_TOKEN,OPENAI_API_KEY,GITHUB_TOKEN"
  ).split(",");
  const env: Record<string, string> = {};
  for (const name of names) {
    const value = process.env[name.trim()];
    if (value) env[name.trim()] = value;
  }
  return env;
}

async function admin(body: Record<string, unknown>) {
  if (!existsSync(adminTokenPath))
    throw new Error(`no hub has run in ${dir}; start one with "berth up"`);
  const response = await fetch(`http://127.0.0.1:${port}/berth/admin`, {
    method: "POST",
    headers: { authorization: `Bearer ${readFileSync(adminTokenPath, "utf8").trim()}` },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Error(`no hub answers on port ${port}; start one with "berth up"`);
  });
  const result: any = await response.json();
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

async function up() {
  const { startHome, freePort, createPairing } = await import("./home.ts");
  const { startFront } = await import("./front.ts");
  const { startHub } = await import("./hub.ts");
  const { Sandboxes } = await import("./sandboxes.ts");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(adminTokenPath))
    writeFileSync(adminTokenPath, randomBytes(32).toString("hex"), { mode: 0o600 });
  const adminToken = readFileSync(adminTokenPath, "utf8").trim();
  const driverName = process.env.BERTH_DRIVER ?? (process.env.E2B_API_KEY ? "e2b" : "docker");
  const env = sandboxEnv();
  const driver =
    driverName === "e2b"
      ? (await import("./drivers/e2b.ts")).e2bDriver({
          template: process.env.BERTH_E2B_TEMPLATE ?? "berth-sandbox",
          env,
        })
      : (await import("./drivers/docker.ts")).dockerDriver(
          process.env.BERTH_IMAGE ?? "berth-sandbox:dev",
          env,
        );
  const home = await startHome(dir);
  const sandboxes = new Sandboxes(
    driver,
    home,
    join(dir, `state-${driver.name}.json`),
    Number(process.env.BERTH_IDLE_MS ?? "300000"),
    join(dir, "settings-log.json"),
  );
  await sandboxes.boot();
  const hubPort = await freePort();
  const hubSecret = randomBytes(32).toString("hex");
  startHub(sandboxes, hubPort, hubSecret);
  startFront({
    host,
    port,
    homeHttp: home.http,
    hubPort,
    hubSecret,
    adminToken,
    admin: async (body) => {
      if (body.op === "list") return sandboxes.list();
      if (body.op === "pair") return createPairing(home.baseDir);
      if (body.op === "create") {
        const created = await sandboxes.create(String(body.name ?? "sandbox"), {
          repo: body.repo,
          setup: body.setup,
          vars: body.vars,
          allow: body.allow,
          secrets: body.secrets,
        });
        return { id: created.id, workspace: created.workspace };
      }
      if (body.op === "sleep") return sandboxes.suspend(body.id).then(() => sandboxes.list());
      if (body.op === "wake") return sandboxes.resume(body.id).then(() => sandboxes.list());
      if (body.op === "delete") return sandboxes.remove(body.id).then(() => sandboxes.list());
      throw new Error(`unknown op ${body.op}`);
    },
  });
  const origin =
    process.env.BERTH_PUBLIC_URL ?? `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
  console.log(
    `[berth] ${driver.name} driver, sandbox env: ${Object.keys(env).join(", ") || "none"}`,
  );
  console.log(`[berth] listening on ${host}:${port}`);
  console.log(
    `[berth] pair a T3 Code client: ${origin}/pair#token=${await createPairing(home.baseDir)}`,
  );
}

const origin = () => process.env.BERTH_PUBLIC_URL ?? `http://127.0.0.1:${port}`;

const commands: Record<string, () => Promise<unknown>> = {
  up,
  pair: async () => console.log(`${origin()}/pair#token=${await admin({ op: "pair" })}`),
  list: async () => console.table(await admin({ op: "list" })),
  create: async () =>
    console.log(
      await admin({
        op: "create",
        name: rest[0] ?? "sandbox",
        repo: flag("repo"),
        setup: flag("setup") ? readFileSync(flag("setup")!, "utf8") : undefined,
        vars: variables(),
        allow: flags("allow"),
        secrets: secrets(),
      }),
    ),
  sleep: async () => console.table(await admin({ op: "sleep", id: rest[0] })),
  wake: async () => console.table(await admin({ op: "wake", id: rest[0] })),
  delete: async () => console.table(await admin({ op: "delete", id: rest[0] })),
  template: async () => {
    const { buildE2bTemplate } = await import("./drivers/e2b.ts");
    const built = await buildE2bTemplate(
      process.env.BERTH_E2B_TEMPLATE ?? "berth-sandbox",
      process.env.BERTH_T3_VERSION ?? "0.1.16",
      (line) => console.log(line),
    );
    console.log(`template ${built.name} ready`);
  },
  help: async () =>
    console.log(
      [
        "berth up                          start the hub",
        "berth pair                        print a pairing link for a T3 Code client",
        "berth create <name> [--repo url] [--setup file] [--env NAME=value]...",
        "             [--secret NAME@host[:Header]]... [--allow host]...",
        "                                  create an environment; each chat gets its own sandbox from it",
        "berth list                        list sandboxes",
        "berth sleep|wake|delete <id>      change one sandbox",
        "berth template                    build the E2B sandbox template",
      ].join("\n"),
    ),
};

(commands[command] ?? commands.help!)().catch((error) => {
  console.error(String(error instanceof Error ? error.message : error));
  process.exit(1);
});
