import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import manifest from "../package.json";

const t3Version = manifest.dependencies.t3;
const templateName = process.env.BERTH_E2B_TEMPLATE ?? `berth-t3-${t3Version.replaceAll(".", "-")}`;
const dir = process.env.BERTH_DIR ?? join(homedir(), ".berth");
const port = Number(process.env.PORT ?? process.env.BERTH_PORT ?? "43918");
const host = process.env.BERTH_HOST ?? "127.0.0.1";
const localToken = join(dir, "admin.token");
const [command = "help", ...rest] = process.argv.slice(2);

function required(name: string, hint: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. ${hint}`);
  return value;
}

function hubUrl() {
  return (process.env.BERTH_URL ?? `http://127.0.0.1:${port}`).replace(/\/$/, "");
}

function adminToken() {
  if (process.env.BERTH_ADMIN_TOKEN) return process.env.BERTH_ADMIN_TOKEN;
  if (existsSync(localToken)) return readFileSync(localToken, "utf8").trim();
  throw new Error("set BERTH_ADMIN_TOKEN to the hub's admin token");
}

async function admin(body: Record<string, unknown>) {
  const response = await fetch(`${hubUrl()}/berth/admin`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken()}` },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Error(`no hub answers at ${hubUrl()}; start one with "berth up" or set BERTH_URL`);
  });
  const result: any = await response.json();
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

async function up() {
  const { Vault } = await import("./vault.ts");
  const { Store } = await import("./store.ts");
  const { startHome, createPairing, freePort } = await import("./home.ts");
  const { restoreHome, keepHome } = await import("./homeState.ts");
  const { startFront } = await import("./front.ts");
  const { startHub } = await import("./hub.ts");
  const { Sandboxes } = await import("./sandboxes.ts");
  const { e2bDriver, ensureE2bTemplate } = await import("./drivers/e2b.ts");

  const vault = new Vault(
    required("BERTH_MASTER_KEY", 'Make one with "bun run berth keygen" and keep it safe.'),
  );
  required("E2B_API_KEY", "Sandboxes run on E2B; create a key at https://e2b.dev.");
  const store = new Store(
    required("DATABASE_URL", "Point it at a Postgres database, e.g. postgres://user:pass@host/db."),
    vault,
  );
  await store.migrate();

  let token = process.env.BERTH_ADMIN_TOKEN ?? (await store.meta("admin-token"));
  const fresh = !token;
  if (!token) {
    token = randomBytes(32).toString("base64url");
    await store.setMeta("admin-token", token);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(localToken, token, { mode: 0o600 });

  const templateReady = ensureE2bTemplate(templateName, t3Version, console.log);
  templateReady.catch((error) =>
    console.error(`[berth] could not build the E2B template ${templateName}: ${error}`),
  );

  const baseDir = join(dir, "home");
  mkdirSync(baseDir, { recursive: true });
  const restored = await restoreHome(store, baseDir);
  const home = await startHome(dir);
  const homeState = keepHome(store, baseDir);
  await homeState.save();

  const sandboxes = new Sandboxes(
    e2bDriver({ template: templateName, ready: templateReady }),
    home,
    store,
    Number(process.env.BERTH_IDLE_MS ?? "300000"),
  );
  await sandboxes.boot();
  const hubPort = await freePort();
  const hubSecret = randomBytes(32).toString("hex");
  startHub(sandboxes, hubPort, hubSecret);

  const ops: Record<string, (body: any) => Promise<unknown> | unknown> = {
    describe: () => sandboxes.describe(),
    list: () => sandboxes.list(),
    pair: async () => {
      const credential = await createPairing(home.baseDir);
      await homeState.save();
      return credential;
    },
    "environment.create": async (body) =>
      (await sandboxes.createEnvironment(body.input)).environment,
    "environment.update": (body) => sandboxes.updateEnvironment(body.id, body.input),
    "environment.delete": (body) => sandboxes.deleteEnvironment(body.id),
    "credential.set": (body) => sandboxes.setCredential(body.input),
    "credential.delete": (body) => sandboxes.removeCredential(body.name),
    "sandbox.sleep": (body) => sandboxes.suspend(body.id),
    "sandbox.wake": (body) => sandboxes.resume(body.id),
    "sandbox.delete": (body) => sandboxes.remove(body.id),
  };
  startFront({
    host,
    port,
    homeHttp: home.http,
    hubPort,
    hubSecret,
    adminToken: token,
    admin: async (body) => {
      const op = ops[body.op];
      if (!op) throw new Error(`unknown op ${body.op}`);
      return op(body);
    },
  });

  const shutdown = async () => {
    homeState.stop();
    await home.stop();
    await homeState.save();
    console.log("[berth] state saved, stopped");
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());

  const origin =
    process.env.BERTH_PUBLIC_URL ??
    process.env.RENDER_EXTERNAL_URL ??
    `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
  console.log(`[berth] listening on ${host}:${port}`);
  console.log(`[berth] restored ${restored} hub state files from the database`);
  console.log(`[berth] settings page: ${origin}/berth`);
  if (fresh)
    console.log(`[berth] admin token (shown once, also kept encrypted in the database): ${token}`);
}

const commands: Record<string, () => Promise<unknown>> = {
  up,
  keygen: async () => {
    const { Vault } = await import("./vault.ts");
    console.log(Vault.generate());
  },
  pair: async () => console.log(`${hubUrl()}/pair#token=${await admin({ op: "pair" })}`),
  list: async () => console.table(await admin({ op: "list" })),
  template: async () => {
    const { buildE2bTemplate } = await import("./drivers/e2b.ts");
    const built = await buildE2bTemplate(templateName, t3Version, (line) => console.log(line));
    console.log(`template ${built.name} ready`);
  },
  help: async () =>
    console.log(
      [
        "berth up         start the hub",
        "berth keygen     print a new BERTH_MASTER_KEY",
        "berth template   build the E2B sandbox template",
        "berth pair       print a pairing link for a T3 Code client",
        "berth list       list sandboxes",
        "",
        "Environments, secrets and credentials are managed on the hub's settings page, /berth.",
      ].join("\n"),
    ),
};

(commands[command] ?? commands.help!)().catch((error) => {
  console.error(String(error instanceof Error ? error.message : error));
  process.exit(1);
});
