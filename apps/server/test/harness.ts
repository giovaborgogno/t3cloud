import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { environmentsGet, T3CloudClient } from "@t3cloud/contract";
import { readConfig, type Config } from "../src/config.ts";
import type { ModelOrigins } from "../src/relay/providers.ts";
import { LOCAL_ACCOUNT } from "../src/sandbox/provider.ts";
import { createT3Cloud, serve, type T3Cloud } from "../src/server.ts";

const ADMIN_URL = process.env.T3CLOUD_TEST_ADMIN_URL ?? "postgres://t3cloud:t3cloud@127.0.0.1:5433/t3cloud";

export interface Harness {
  readonly t3cloud: T3Cloud;
  readonly url: string;
  readonly config: Config;
  readonly signUp: (email: string, name?: string) => Promise<Member>;
  readonly close: () => Promise<void>;
}

export interface Member {
  readonly email: string;
  readonly cookie: string;
  readonly bearer: string;
  readonly client: T3CloudClient;
  readonly userId: string;
}

async function freshDatabase(name: string) {
  const admin = new SQL(ADMIN_URL);
  await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.unsafe(`CREATE DATABASE "${name}"`);
  await admin.close();
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

async function freePort() {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  return port!;
}

export async function startHarness(overrides: Record<string, string> = {}, modelOrigins?: ModelOrigins): Promise<Harness> {
  const name = `t3cloud_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const databaseUrl = await freshDatabase(name);
  const sandboxes = mkdtempSync(join(tmpdir(), "t3cloud-test-"));
  const port = await freePort();
  const config = readConfig({
    PORT: String(port),
    T3CLOUD_URL: `http://127.0.0.1:${port}`,
    DATABASE_URL: databaseUrl,
    T3CLOUD_MASTER_KEY: "test-master-key-that-is-long-enough-0123456789",
    T3CLOUD_DEV_LOGIN: "1",
    T3CLOUD_SANDBOX: "local",
    T3CLOUD_T3_CONNECT_URL: "http://127.0.0.1:9",
    T3CLOUD_LOCAL_SANDBOX_DIR: sandboxes,
    ...overrides,
  });
  const t3cloud = await createT3Cloud(config, modelOrigins);
  const fiber = serve(t3cloud, port, "127.0.0.1");
  const url = config.publicUrl;
  for (let attempt = 0; attempt < 100; attempt++) {
    const ok = await fetch(`${url}/healthz`).then((response) => response.ok, () => false);
    if (ok) break;
    await Bun.sleep(50);
  }
  const stopUnusedDefaultBuild = async (client: T3CloudClient) => {
    const { build } = await client.call(environmentsGet, { id: "default" });
    if (!build) return;
    await t3cloud.fleet.stopBuild(build.id);
    await t3cloud.fleet.waitForBuild(build.id);
  };
  const signUp = async (email: string, name = email.split("@")[0]!) => {
    const response = await fetch(`${url}/t3cloud/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url },
      body: JSON.stringify({ email, password: "correct-horse-battery", name }),
    });
    if (!response.ok) throw new Error(`sign-up failed: ${response.status} ${await response.text()}`);
    const body = (await response.json()) as { token: string; user: { id: string } };
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const client = new T3CloudClient({ baseUrl: url, bearer: body.token });
    if (config.sandboxProvider === "local") await stopUnusedDefaultBuild(client);
    return { email, cookie, bearer: body.token, userId: body.user.id, client };
  };
  return {
    t3cloud,
    url,
    config,
    signUp,
    close: async () => {
      await Effect.runPromise(Fiber.interrupt(fiber));
      const { fleet } = t3cloud;
      await Promise.all([...fleet["builds"].keys()].map((id) => fleet.stopBuild(id)));
      if (config.sandboxProvider === "local")
        for (const sandbox of await t3cloud.services.provider.list(LOCAL_ACCOUNT))
          await t3cloud.services.provider.kill(LOCAL_ACCOUNT, sandbox.ref).catch(() => undefined);
      await t3cloud.stop();
      rmSync(sandboxes, { recursive: true, force: true });
      const admin = new SQL(ADMIN_URL);
      await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.close();
    },
  };
}

export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let last = await read();
  while (!done(last)) {
    if (Date.now() > deadline) throw new Error(`timed out; last value: ${JSON.stringify(last)}`);
    await Bun.sleep(100);
    last = await read();
  }
  return last;
}
