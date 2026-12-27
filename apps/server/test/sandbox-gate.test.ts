import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { sandboxGate } from "../src/sandbox/gate.ts";
import type { SandboxAccount, SandboxProvider } from "../src/sandbox/provider.ts";
import { e2b } from "../src/sandbox/sdk/e2b.ts";
import { SandboxError } from "../src/sandbox/sdk/errors.ts";
import { startFakeE2B, type Seen } from "./fake-e2b.ts";
import { e2bProvider as officialE2b } from "./fixtures/official-e2b.ts";

const key = `e2b_${"0123456789abcdef".repeat(2)}01234567`;
const account: SandboxAccount = { provider: "e2b", credentials: { apiKey: key } };
const size = { cpus: 2, memoryGb: 4, diskGb: 10 };
const gate = () => sandboxGate({ e2b: { label: "E2B", root: "/t3cloud", open: e2b } });
const template = { source: { kind: "template", name: "tpl" }, metadata: { t3cloud: "build" }, network: { allowOut: null }, resources: size } as const;

const environment = ["E2B_API_URL", "E2B_SANDBOX_URL", "E2B_DOMAIN"] as const;
const before = environment.map((name) => [name, process.env[name]] as const);
let fake: ReturnType<typeof startFakeE2B>;

function useFake() {
  fake = startFakeE2B();
  process.env.E2B_API_URL = fake.apiUrl;
  process.env.E2B_SANDBOX_URL = fake.sandboxUrl;
  delete process.env.E2B_DOMAIN;
}

afterAll(() => {
  for (const [name, value] of before)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

type Step = readonly [name: string, run: (provider: SandboxProvider, log: (line: string) => void) => Promise<unknown>];

const steps: readonly Step[] = [
  ["limits", (p) => p.limits(account)],
  ["prepare", (p, log) => p.prepare(account, "base", "0.1.0", size, "linux", log, async () => ({ labels: {}, made: async () => undefined }))],
  ["prepare again", (p, log) => p.prepare(account, "base", "0.1.0", size, "linux", log, async () => ({ labels: {}, made: async () => undefined }))],
  ["create from a template", (p) => p.create(account, template)],
  ["create from a snapshot with a closed network", (p) =>
    p.create(account, { source: { kind: "snapshot", id: "snap" }, metadata: {}, network: { allowOut: ["github.com", "*.npmjs.org"] }, resources: size })],
  ["exec", (p) => p.exec(account, "sbx1", "stdout:hi stderr:no exit 3")],
  ["exec as root with a timeout", (p) => p.exec(account, "sbx1", "stdout:hi", { root: true, timeoutMs: 1234 })],
  ["exec killed by a signal", (p) => p.exec(account, "sbx1", "exit -1")],
  ["exec with a split character", (p) => p.exec(account, "sbx1", "split-utf8")],
  ["exec that times out", (p) => p.exec(account, "sbx1", "hang", { timeoutMs: 300 })],
  ["exec that loses its stream", (p) => p.exec(account, "sbx1", "drop")],
  ["writeFile", (p) => p.writeFile(account, "sbx1", "/t3cloud/a b/ñ.sh", "héllo\n")],
  ["writeFile empty", (p) => p.writeFile(account, "sbx1", "/t3cloud/empty", "")],
  ["writeFile binary", (p) => p.writeFile(account, "sbx1", "/t3cloud/handoff.bundle", new Uint8Array([0, 255, 128, 10, 13]))],
  ["snapshot", (p) => p.snapshot(account, "sbx1")],
  ["deleteSnapshot", (p) => p.deleteSnapshot(account, "snap-sbx1")],
  ["pause", (p) => p.pause(account, "sbx1")],
  ["pause twice", (p) => p.pause(account, "sbx1")],
  ["state while paused", (p) => p.state(account, "sbx1")],
  ["resume", (p) => p.resume(account, "sbx1")],
  ["state while running", (p) => p.state(account, "sbx1")],
  ["state of a missing one", (p) => p.state(account, "nope")],
  ["keepAlive", (p) => p.keepAlive(account, "sbx1")],
  ["endpoint", (p) => p.endpoint(account, "sbx1", 3773)],
  ["list over two pages", async (p) => {
    await p.create(account, template);
    return p.list(account);
  }],
  ["kill", (p) => p.kill(account, "sbx1")],
  ["kill twice", (p) => p.kill(account, "sbx1")],
  ["resume a missing one", (p) => p.resume(account, "sbx1")],
  ["exec in a missing one", (p) => p.exec(account, "sbx1", "true")],
];

const isPoll = ({ path, query }: Seen) => path.endsWith("/status") && query.logsOffset !== "0";
const orderOf = ({ method, path, body }: Seen) => `${method} ${path} ${Object.values((body ?? {}) as object).filter(Number.isInteger)}`;
const inStableOrder = (requests: readonly Seen[]) =>
  requests.filter((entry) => !isPoll(entry)).toSorted((a, b) => orderOf(a).localeCompare(orderOf(b)));

async function script(provider: SandboxProvider) {
  useFake();
  const lines: string[] = [];
  const taken = new Map<string, { answer: unknown; requests: Seen[] }>();
  try {
    for (const [name, run] of steps) {
      const from = fake.seen.length;
      const answer = await run(provider, (line) => lines.push(line)).then((value) => value ?? "nothing", () => "throws");
      taken.set(name, { answer, requests: inStableOrder(fake.seen.slice(from)) });
    }
  } finally {
    await fake.stop();
  }
  return { taken, lines };
}

describe("E2B through the gate matches the official package", () => {
  let official: Awaited<ReturnType<typeof script>>;
  let ours: Awaited<ReturnType<typeof script>>;

  beforeAll(async () => {
    official = await script(officialE2b());
    ours = await script(gate());
  }, 60_000);

  test.each(steps.map(([name]) => name))("%s", (name) => {
    expect(ours.taken.get(name)).toEqual(official.taken.get(name)!);
  });

  test("the script did reach E2B and saw both answers and failures", () => {
    expect([...official.taken.values()].filter(({ answer }) => answer === "throws")).toHaveLength(4);
    expect([...official.taken.values()].flatMap(({ requests }) => requests).length).toBeGreaterThan(40);
  });

  test("the build log keeps E2B's own lines", () => {
    const step = official.lines.find((line) => line.endsWith("step one"));
    expect(step).toBeDefined();
    expect(ours.lines).toContain(step!);
  });
});

describe("what the gate does with E2B", () => {
  beforeEach(useFake);
  afterEach(() => fake.stop());

  const refusal = async (promise: Promise<unknown>) => {
    const error = await promise.then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(SandboxError);
    return error as SandboxError;
  };
  const sent = (match: string) => fake.seen.filter(({ method, path }) => `${method} ${path}`.includes(match));

  test("a started server gets no deadline, and starting it doesn't wait for it", async () => {
    const provider = gate();
    const ref = await provider.create(account, template);
    const started = performance.now();
    await provider.spawn(account, ref, "hang");
    expect(performance.now() - started).toBeLessThan(2_000);
    const [start] = sent("/process.Process/Start");
    expect(start!.headers).not.toHaveProperty("connect-timeout-ms");
    expect(start!.body).toEqual({ process: { cmd: "/bin/bash", args: ["-l", "-c", "hang"] }, stdin: false });
  });

  test("a command that times out or loses its stream never costs the sandbox", async () => {
    const provider = gate();
    const ref = await provider.create(account, template);
    expect(await refusal(provider.exec(account, ref, "hang", { timeoutMs: 200 }))).toMatchObject({ code: "timeout", sandboxId: ref });
    expect(await refusal(provider.exec(account, ref, "drop"))).toMatchObject({ code: "outcome_unknown", sandboxId: ref });
    expect(sent("/process.Process/Start")).toHaveLength(2);
    expect(sent("DELETE")).toHaveLength(0);
    expect(await provider.state(account, ref)).toBe("running");
  });

  test("a sandbox stays awake while a long command runs", async () => {
    const provider = gate();
    const ref = await provider.create(account, template);
    const ticks = spyOn(globalThis, "setInterval").mockImplementation(((tick: () => void) => setTimeout(tick, 0)) as never);
    try {
      expect(await refusal(provider.exec(account, ref, "hang", { timeoutMs: 200 }))).toMatchObject({ code: "timeout" });
    } finally {
      ticks.mockRestore();
    }
    expect(sent(`POST /sandboxes/${ref}/timeout`)).toHaveLength(1);
  });

  test("a busy API is asked again, a command is not", async () => {
    const provider = gate();
    fake.failNext("POST /v2/sandboxes", 503);
    const ref = await provider.create(account, template);
    expect(sent("POST /v2/sandboxes")).toHaveLength(2);
    fake.failNext("/process.Process/Start", 503);
    expect((await refusal(provider.exec(account, ref, "stdout:hi"))).code).toBe("unavailable");
    expect(sent("/process.Process/Start")).toHaveLength(1);
  });

  test("an error says what E2B said without the key", async () => {
    fake.failNext("POST /v2/sandboxes", 401, { message: `the key ${key} is not valid` });
    const error = await refusal(gate().create(account, template));
    expect(error).toMatchObject({ code: "auth", status: 401, provider: "e2b" });
    expect(error.message).toContain("is not valid");
    expect(error.message).not.toContain(key);
  });

  test("a redirect is refused, so the key never follows one", async () => {
    let followed = 0;
    const elsewhere = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (followed++, Response.json({})) });
    const redirecting = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.redirect(`http://127.0.0.1:${elsewhere.port}/`, 307) });
    process.env.E2B_API_URL = `http://127.0.0.1:${redirecting.port}`;
    try {
      expect((await refusal(gate().create(account, template))).message).toContain("redirect");
      expect(followed).toBe(0);
    } finally {
      await Promise.all([elsewhere.stop(true), redirecting.stop(true)]);
    }
  });

  test("a key is only sent over https", async () => {
    process.env.E2B_API_URL = "http://e2b.example.com";
    expect((await refusal(gate().list(account))).message).toContain("https");
  });

  test("two accounts don't share limits, templates or connections", async () => {
    const provider = gate();
    const otherKey = `e2b_${"f".repeat(40)}`;
    const other: SandboxAccount = { provider: "e2b", credentials: { apiKey: otherKey } };
    await Promise.all([provider.limits(account), provider.limits(account)]);
    expect(sent("/v3/templates")).toHaveLength(3);
    await provider.limits(other);
    expect(sent("/v3/templates").map(({ headers }) => headers["x-api-key"])).toEqual([
      ...Array<string>(3).fill(key), ...Array<string>(3).fill(otherKey),
    ]);
  });

  test("limits that could not be read are read again", async () => {
    const provider = gate();
    fake.failNext("/v3/templates", 500, { message: "broken" }, 3);
    await expect(provider.limits(account)).rejects.toThrow("did not say its limits");
    expect(await provider.limits(account)).toEqual({ cpus: 8, memoryGb: 8, diskGb: 25 });
  });

  test("a provider this server doesn't have is refused", async () => {
    await expect(gate().create({ provider: "local", credentials: {} }, template)).rejects.toThrow("no local sandboxes");
  });
});
