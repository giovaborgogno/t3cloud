import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  disksOf, fixedSizes, initialResources, movedSize, networkProblem, offeredSize, SANDBOX_PROVIDER_IDS, SANDBOX_PROVIDERS, shapesOf, sizeProblem, systemProblem,
  withShape, type SandboxProviderId, type SandboxSystem,
} from "@t3cloud/contract";
import { readConfig } from "../src/config.ts";
import { endpointUrl, socketUrl } from "../src/sandbox/endpoint.ts";
import { sandboxGate } from "../src/sandbox/gate.ts";
import { sandboxImage } from "../src/sandbox/image.ts";
import { memoryImages } from "../src/sandbox/image-store.ts";
import type { SandboxAccount } from "../src/sandbox/provider.ts";
import { SANDBOX_ENTRIES, SDK_PROVIDERS } from "../src/sandbox/providers.ts";
import { boatLimits, boatState } from "../src/sandbox/sdk/boat.ts";
import { bridge, type SdkBinding } from "../src/sandbox/sdk/bridge.ts";
import { SandboxError } from "../src/sandbox/sdk/errors.ts";
import { instaboxLimits } from "../src/sandbox/sdk/instabox.ts";
import { PREPARE_BASE } from "../src/sandbox/sdk/user.ts";
import { createT3Cloud } from "../src/server.ts";
import { fakeSdkProvider } from "./fixtures/sdk-provider.ts";

const sdkIds = SANDBOX_PROVIDER_IDS.filter((id): id is Exclude<SandboxProviderId, "e2b"> => id !== "e2b");
const dummy = { apiKey: `test_${"0123456789abcdef".repeat(3)}`, teamId: "team_test", projectId: "prj_test", workspace: "test" };

describe("the provider registry", () => {
  test("every provider has an entry with the same name", () => {
    expect(Object.keys(SANDBOX_ENTRIES).toSorted()).toEqual([...SANDBOX_PROVIDER_IDS].toSorted());
    for (const id of SANDBOX_PROVIDER_IDS) expect(SANDBOX_ENTRIES[id].label).toBe(SANDBOX_PROVIDERS[id].name);
  });

  test.each(sdkIds)("%s declares what its adapter really supports", (id) => {
    const binding = SDK_PROVIDERS[id](dummy, 600_000);
    expect(Boolean(binding.pause ?? binding.sandboxes.pause)).toBe(true);
    expect(Boolean(binding.resume ?? binding.sandboxes.resume)).toBe(true);
    expect(Boolean(binding.sandboxes.snapshot)).toBe(true);
    expect(Boolean(binding.deleteSnapshot ?? binding.sandboxes.deleteSnapshot)).toBe(true);
  });

  test("Maritime never ends an idle sandbox, because that deletes its disk", async () => {
    const real = globalThis.fetch;
    const sent: { method: string; path: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      sent.push({ method: request.method, path: new URL(request.url).pathname, body: await request.json() });
      return Response.json({});
    }) as typeof fetch;
    try {
      const { lifetime, afterCreate } = SDK_PROVIDERS.maritime(dummy, 600_000);
      expect(lifetime).toEqual({ timeoutMs: 24 * 60 * 60_000 });
      await afterCreate!("sbx-1", { cpus: 2, memoryGb: 4, diskGb: 10 });
      expect(sent).toEqual([{ method: "PATCH", path: "/v1/sandboxes/sbx-1", body: { keepAwake: true } }]);
    } finally {
      globalThis.fetch = real;
    }
  });

  test("removing a thread at Vercel deletes the snapshots of its sleeps, and a build keeps its own", async () => {
    const real = globalThis.fetch;
    const removed: string[] = [];
    const now = Date.now();
    const session = {
      id: "session", memory: 4096, vcpus: 2, region: "iad1", timeout: 600_000, status: "running", requestedAt: now, createdAt: now, updatedAt: now, cwd: "/",
    };
    const saved = (id: string, status: string) => ({ id, status, sourceSessionId: "session", region: "iad1", sizeBytes: 1, createdAt: now, updatedAt: now });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const { method, url } = new Request(input, init);
      const path = new URL(url).pathname.split("/v2/sandboxes/")[1]!;
      if (method === "DELETE") removed.push(path);
      if (path === "snapshots")
        return Response.json({ snapshots: [saved("slept", "created"), saved("gone", "created"), saved("old", "deleted")], pagination: { count: 3, next: null } });
      if (path === "snapshots/gone") return Response.json({ error: { code: "not_found", message: "gone" } }, { status: 404 });
      if (path.startsWith("snapshots/")) return Response.json({ snapshot: saved(path.slice("snapshots/".length), "created") });
      const sandbox = {
        name: path, persistent: true, status: "running", createdAt: now, updatedAt: now, currentSessionId: "session", tags: { "sandbox-sdk": "1", t3cloud: path },
      };
      return Response.json({ sandbox, session, routes: [] });
    }) as typeof fetch;
    try {
      const { sandboxes } = SDK_PROVIDERS.vercel(dummy, 600_000);
      await sandboxes.destroy("thread");
      expect(removed).toEqual(["snapshots/slept", "thread"]);
      await sandboxes.destroy("build");
      expect(removed.slice(2)).toEqual(["build"]);
    } finally {
      globalThis.fetch = real;
    }
  });

  const answering = async <T>(answer: (method: string, path: string, body: unknown) => unknown, work: () => Promise<T>) => {
    const real = globalThis.fetch;
    const sent: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      const text = await request.text();
      const body = text ? JSON.parse(text) : undefined;
      sent.push([request.method, path, ...(text ? [JSON.stringify(body)] : [])].join(" "));
      return Response.json(answer(request.method, path, body));
    }) as typeof fetch;
    try {
      return { sent, result: await work() };
    } finally {
      globalThis.fetch = real;
    }
  };

  test("Freestyle grows the image's machine only when the size is not its base's", async () => {
    const { resizeBuilder } = SDK_PROVIDERS.freestyle(dummy, 600_000);
    const { sent } = await answering(() => ({}), async () => {
      await resizeBuilder!("vm-1", { cpus: 4, memoryGb: 8, diskGb: 32 });
      await resizeBuilder!("vm-1", { cpus: 4, memoryGb: 16, diskGb: 64 });
    });
    expect(sent).toEqual(['POST /v5/vms/vm-1/resize {"cpu":4,"memory":16384,"storage":65536}']);
  });

  test("Agent37 grows a virtual machine past what it can be created with, and waits for it", async () => {
    const { size, resizeBuilder } = SDK_PROVIDERS.agent37(dummy, 600_000);
    const wanted = { cpus: 8, memoryGb: 64, diskGb: 100 };
    expect(size!(wanted)).toEqual({ cpu: 4, memoryMb: 32_768 });
    let resources = { cpu: 4, memory: 32, disk: 24 };
    const { sent } = await answering((method, _, body) => {
      if (method === "POST") resources = body as typeof resources;
      return { id: "vm-1", status: "running", resources };
    }, async () => {
      await resizeBuilder!("vm-1", wanted);
      await resizeBuilder!("vm-1", wanted);
    });
    expect(sent).toEqual([
      "GET /v1/instances/vm-1", 'POST /v1/instances/vm-1/resize {"cpu":8,"memory":64,"disk":100}', "GET /v1/instances/vm-1", "GET /v1/instances/vm-1",
    ]);
  });

  test("Agent37 only offers sizes that fit in the memory the account may run at once", async () => {
    const { sent, result } = await answering(() => ({ memory_limit_gb: 32 }), () => SDK_PROVIDERS.agent37(dummy, 600_000).limits!());
    expect(sent).toEqual(["GET /v1/billing"]);
    expect(Math.max(...fixedSizes("agent37", result)!.map(({ memoryGb }) => memoryGb))).toBe(32);
    expect(initialResources(result, "agent37")).toEqual({ cpus: 4, memoryGb: 16, diskGb: 30 });
  });

  test("Agent37 saves an image as a template instead of a second machine", async () => {
    const { sandboxes, deleteSnapshot } = SDK_PROVIDERS.agent37(dummy, 600_000);
    const { sent, result } = await answering(() => ({ status: "ready" }), async () => {
      const saved = await sandboxes.snapshot!("vm-1");
      await deleteSnapshot!(saved.id);
      return saved.id;
    });
    expect(result).toMatch(/^t3cloud-[a-z0-9-]{36}$/);
    expect(sent).toEqual([`POST /v1/instances/vm-1/snapshot {"name":"${result}"}`, `GET /v1/templates/${result}`, `DELETE /v1/templates/${result}`]);
  });

  test("Agent37 removes an image it could not finish saving", async () => {
    const { sandboxes } = SDK_PROVIDERS.agent37(dummy, 600_000);
    const { sent, result } = await answering(() => ({ status: "failed" }), () => sandboxes.snapshot!("vm-1").then(() => "saved", (error: Error) => error.message));
    expect(result).toContain("the snapshot did not finish: it is failed");
    expect(sent.map((call) => call.split(" ")[0])).toEqual(["POST", "GET", "DELETE"]);
  });

  test("Agent37 starts a thread from its saved template", async () => {
    const { sandboxes } = SDK_PROVIDERS.agent37(dummy, 600_000);
    const created: unknown[] = [];
    await answering((method, path, body) => {
      if (method === "POST" && path === "/v1/instances") created.push(body);
      const metadata = (created[0] as { metadata?: object } | undefined)?.metadata ?? {};
      return { id: "vm-2", status: "running", metadata: { ...metadata, sandbox_sdk_id: "vm-2" }, created: 1_764_662_400, data: [], exit_code: 0, stdout: "", stderr: "", truncated: false };
    }, () => sandboxes.create({ from: "t3cloud-saved", labels: { t3cloud: "thread" }, network: "all" }));
    expect(created).toMatchObject([{ template: "t3cloud-saved", type: "vm" }]);
  });

  test("Instabox grows the disk of the image's machine when more than 20 GB are asked for", async () => {
    const { resizeBuilder } = SDK_PROVIDERS.instabox(dummy, 600_000);
    const { sent } = await answering(() => ({}), async () => {
      await resizeBuilder!("m-1", { cpus: 4, memoryGb: 8, diskGb: 20 });
      await resizeBuilder!("m-1", { cpus: 8, memoryGb: 16, diskGb: 100 });
    });
    expect(sent).toEqual(['PATCH /v1/machines/m-1 {"persistentDiskGiB":100}']);
  });

  test("Instabox offers what the personal org's plan allows", async () => {
    const spec = (vcpus: number) => ({ vcpus, memMiB: vcpus * 2048 });
    const orgs = [
      { personal: false, allowedSpecs: [spec(32)], limits: { maxDiskGiB: 1024 } },
      { personal: true, allowedSpecs: [spec(4), spec(2), spec(8)], limits: { maxDiskGiB: 200 } },
    ];
    const { sent, result } = await answering(() => ({ orgs }), () => SDK_PROVIDERS.instabox(dummy, 600_000).limits!());
    expect(sent).toEqual(["GET /v1/orgs"]);
    expect(result).toEqual({ cpus: 8, memoryGb: 16, diskGb: 200 });
    const free = instaboxLimits([{ personal: true, allowedSpecs: [spec(4)], limits: { maxDiskGiB: 20 } }]);
    expect(initialResources(free, "instabox")).toEqual({ cpus: 4, memoryGb: 8, diskGb: 20 });
    expect(initialResources(result, "instabox")).toEqual({ cpus: 8, memoryGb: 16, diskGb: 30 });
    expect(instaboxLimits([])).toEqual(SANDBOX_PROVIDERS.instabox.limits);
  });

  test("Instabox answers a snapshot before it is uploaded, and says when it is", async () => {
    let uploaded = false;
    const { forking } = SDK_PROVIDERS.instabox(dummy, 600_000);
    const { sent } = await answering((method) => ({ id: "sn-1", status: method === "GET" && uploaded ? "ready" : "pending" }), async () => {
      const { id, saved } = await forking!.start("m-1");
      expect(id).toBe("sn-1");
      expect(await Promise.race([saved.then(() => "saved"), Bun.sleep(50).then(() => "uploading")])).toBe("uploading");
      uploaded = true;
      await saved;
    });
    expect(sent[0]).toStartWith("POST /v1/machines/m-1/snapshots");
    expect(new Set(sent.slice(1))).toEqual(new Set(["GET /v1/snapshots/sn-1"]));
    const failed = await answering((method) => ({ id: "sn-2", status: method === "GET" ? "failed" : "pending", error: "disk gone" }), async () =>
      (await forking!.start("m-1")).saved.then(() => "saved", (error: Error) => error.message));
    expect(failed.result).toContain("disk gone");
    let reads = 0;
    const cut = await answering((method) => {
      if (method === "GET" && ++reads === 1) throw Object.assign(new Error("closed"), { code: "ECONNRESET" });
      return { id: "sn-3", status: method === "GET" ? "ready" : "pending" };
    }, async () => (await forking!.start("m-1")).saved.then(() => "saved"));
    expect(cut.result).toBe("saved");
  });

  test("Instabox waits only for the snapshots of the machine it is about to remove", async () => {
    const { forking } = SDK_PROVIDERS.instabox(dummy, 600_000);
    let reads = 0;
    const list = () => ({ snapshots: [
      { id: "sn-1", sourceMachineId: "m-1", status: ++reads > 1 ? "ready" : "pending" },
      { id: "sn-2", sourceMachineId: "m-2", status: "pending" },
    ] });
    await answering(list, () => forking!.untilSaved("m-1"));
    expect(reads).toBe(2);
  });

  test("Instabox copies a running machine with its own labels, and removes a copy that failed", async () => {
    const { forking } = SDK_PROVIDERS.instabox(dummy, 600_000);
    const answer = (state: string) => (method: string, path: string) =>
      path.endsWith("/fork") ? { id: "op-1", machineId: "m-2", state: "running" } : path.startsWith("/v1/operations/") ? { id: "op-1", machineId: "m-2", state } : { id: "op-2", machineId: "m-2", state: "succeeded", method };
    const { sent, result } = await answering(answer("succeeded"), () => forking!.fork("m-1", { t3cloud: "thread" }));
    expect(result).toBe("m-2");
    expect(sent[0]).toStartWith("POST /v1/machines/m-1/fork");
    expect(sent[0]).toContain('"metadata":{"t3cloud":"thread"}');
    const failed = await answering(answer("failed"), () => forking!.fork("m-1", {}).then(() => "copied", (error: Error) => error.message));
    expect(failed.result).toContain("the copy ended failed");
    expect(failed.sent.some((line) => line.startsWith("DELETE /v1/machines/m-2"))).toBe(true);
  });

  const boatMachine = (state: string, more: object = {}) => ({ sandbox: { id: "bx_1", state, createdAt: "2026-12-26T00:00:00Z", ...more } });
  const calls = (sent: readonly string[]) => sent.map((call) => call.split(" ").slice(0, 2).join(" ").replace("/api/v1", ""));

  test("Boat starts a thread from its snapshot, private, without the account's secrets, and with stops that keep databases whole", async () => {
    const { sandboxes } = SDK_PROVIDERS.boat(dummy, 600_000);
    const created: unknown[] = [];
    await answering((_, __, body) => (created.push(body), boatMachine("provisioning")), () =>
      sandboxes.create({ from: "t3cloud-saved", labels: { t3cloud: "thread" }, size: { cpu: 8, memoryMb: 16_384 } }));
    expect(created).toEqual([{
      from: "t3cloud-saved", keepFiles: true, type: "large", labels: { t3cloud: "thread" }, ttlSeconds: 600, noEnv: true, visibility: "private",
      setupScript: "sudo touch /etc/boat-exact-stop",
    }]);
  });

  test("Boat asks again for the same sandbox when it does not hear back, instead of paying for two", async () => {
    const { sandboxes } = SDK_PROVIDERS.boat(dummy, 600_000);
    const keys: (string | null)[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      keys.push(new Request(input, init).headers.get("idempotency-key"));
      return keys.length === 1 ? Response.json({ error: "unavailable" }, { status: 503 }) : Response.json(boatMachine("provisioning"));
    }) as typeof fetch;
    try {
      expect((await sandboxes.create({ from: "t3cloud-saved", labels: {} })).id).toBe("bx_1");
    } finally {
      globalThis.fetch = real;
    }
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[a-z0-9-]{36}$/);
    expect(keys[1]).toBe(keys[0]!);
  });

  test("Boat refuses to build an image on a plan that can't save it", async () => {
    const { sandboxes } = SDK_PROVIDERS.boat(dummy, 600_000);
    const attempt = (available: boolean) => answering(
      (method) => (method === "GET" ? { features: [{ key: "savedSnapshots", label: "Saved snapshots", available }] } : boatMachine("provisioning")),
      () => sandboxes.create({ labels: { t3cloud: "image" }, network: "all" }).then(({ id }) => id, (error: Error) => error.message),
    );
    const refused = await attempt(false);
    expect(refused.result).toContain("$100 plan");
    expect(calls(refused.sent)).toEqual(["GET /limits"]);
    expect((await attempt(true)).result).toBe("bx_1");
  });

  test("Boat waits for a sandbox to be ready, and says why one did not start", async () => {
    const { afterCreate } = SDK_PROVIDERS.boat(dummy, 600_000);
    const resources = { cpus: 4, memoryGb: 8, diskGb: 51 };
    const states = ["provisioning", "ready"];
    const { sent } = await answering(() => boatMachine(states.shift()!), () => afterCreate!("bx_1", resources));
    expect(sent).toHaveLength(2);
    const { result } = await answering(() => boatMachine("error", { error: "no machine" }), () => afterCreate!("bx_1", resources).catch((error: Error) => error.message));
    expect(result).toContain("it is error (no machine)");
  });

  test("Boat sleeps with an exact stop and waits until the disk is saved", async () => {
    const { pause } = SDK_PROVIDERS.boat(dummy, 600_000);
    const states = ["archiving", "archived"];
    const { sent } = await answering((method) => (method === "POST" ? {} : boatMachine(states.shift()!)), () => pause!("bx_1"));
    expect(sent[0]).toBe('POST /api/v1/sandboxes/bx_1/stop {"exact":true}');
    expect(sent).toHaveLength(3);
    const { result } = await answering(() => boatMachine("running", { stop: { status: "failed", error: "disk busy" } }), () => pause!("bx_1").catch((error: Error) => error.message));
    expect(result).toContain("did not stop: disk busy");
  });

  test("Boat wakes a sandbox only after its stop has finished", async () => {
    const { resume } = SDK_PROVIDERS.boat(dummy, 600_000);
    const states = ["archiving", "archived", "ready"];
    const { sent } = await answering((method) => (method === "POST" ? {} : boatMachine(states.shift()!)), () => resume!("bx_1"));
    expect(calls(sent)).toEqual(["GET /sandboxes/bx_1", "GET /sandboxes/bx_1", "POST /sandboxes/bx_1/resume", "GET /sandboxes/bx_1"]);
    expect(sent[2]).toEndWith('{"ttlSeconds":600}');
  });

  test("Boat keeps a sandbox awake without ever shortening its life", async () => {
    const { sent } = await answering(() => boatMachine("running"), () => SDK_PROVIDERS.boat(dummy, 600_000).keepRunning!("bx_1"));
    expect(sent).toEqual(['PATCH /api/v1/sandboxes/bx_1 {"ttlSeconds":600,"extendOnly":true}']);
  });

  test("Boat saves an exact snapshot, and removes one it could not finish", async () => {
    const { sandboxes } = SDK_PROVIDERS.boat(dummy, 600_000);
    const save = (status: string) => answering(() => ({ snapshot: { status, error: "disk full" } }), () => sandboxes.snapshot!("bx_1").then(({ id }) => id, (error: Error) => error.message));
    const saved = await save("ready");
    expect(saved.result).toMatch(/^t3cloud-[a-z0-9-]{36}$/);
    expect(saved.sent).toEqual([
      'PATCH /api/v1/sandboxes/bx_1 {"ttlSeconds":1800,"extendOnly":true}',
      `POST /api/v1/saved-snapshots {"sandboxId":"bx_1","name":"${saved.result}","exact":true}`,
      `GET /api/v1/saved-snapshots/${saved.result}`,
    ]);
    const failed = await save("failed");
    expect(failed.result).toContain("the snapshot was not saved: disk full");
    expect(failed.sent.at(-1)).toStartWith("DELETE /api/v1/saved-snapshots/t3cloud-");
  });

  test("Boat lists only t3cloud's sandboxes, over every page", async () => {
    const page = (id: string, labels: object, more: boolean) => ({ sandboxes: [{ ...boatMachine("archived").sandbox, id, labels }], pageInfo: { hasMore: more, nextCursor: more ? "next" : null } });
    const pages = [page("bx_1", { t3cloud: "thread" }, true), page("bx_2", {}, false)];
    const { sent, result } = await answering(() => pages.shift()!, () => SDK_PROVIDERS.boat(dummy, 600_000).list!());
    expect(sent).toHaveLength(2);
    expect(result).toEqual([{ ref: "bx_1", metadata: { t3cloud: "thread" }, state: "paused" }]);
  });

  test("Boat offers the machines the plan allows, and knows when a disk is gone", () => {
    const machineTypes = ["small", "default", "large", "xlarge"].map((type) => ({ type, available: type !== "xlarge" }));
    expect(boatLimits({ machineTypes })).toEqual({ cpus: 8, memoryGb: 16, diskGb: 111 });
    expect(boatLimits({})).toEqual(SANDBOX_PROVIDERS.boat.limits);
    expect(boatState({ state: "archived" })).toBe("paused");
    expect(boatState({ state: "archived", dataExpiredAt: "2026-12-26T00:00:00Z" })).toBe("gone");
    expect(boatState({ state: "cancelled" })).toBe("gone");
  });

  test("the image moves the home folders to the disk that holds the workspace, and only where that is another disk", () => {
    const steps = (root?: string) => sandboxImage("base", "0.1.0", { cpus: 4, memoryGb: 16, diskGb: 30 }, "linux", root).steps.map(({ command }) => command);
    expect(steps()).toContain("mkdir -p /t3cloud && chmod 777 /t3cloud");
    expect(steps().join()).not.toContain("ln -s");
    expect(PREPARE_BASE).toContain('ln -s "$home" /home/user');
    const step = steps("/data/t3cloud").find((command) => command.includes("ln -s"));
    expect(step).toContain("for home in /root /home/user;");
    expect(step).toContain("ln -s /data/t3cloud-homes$home $home");
  });

  test("t3os starts from Instabox's own template, and Linux from its default one", async () => {
    const size = { cpus: 4, memoryGb: 8, diskGb: 20 };
    const linux = sandboxImage("base", "0.1.0", size);
    const t3os = sandboxImage("base", "0.1.0", size, "t3os");
    expect([linux.system, t3os.system]).toEqual(["linux", "t3os"]);
    expect(t3os.name).toBe(`${linux.name}-t3os`);
    expect(t3os.steps).toEqual(linux.steps);
    const { sandboxes, base } = SDK_PROVIDERS.instabox(dummy, 600_000);
    const templateOf = async (provider: Pick<typeof sandboxes, "create">) => {
      const { sent } = await answering(() => ({ error: { code: "invalid_key" } }), () => provider.create({ ports: [] } as never).catch(() => undefined));
      return /"templateId":"([^"]+)"/.exec(sent.join())?.[1];
    };
    expect(await templateOf(base!(size, "t3os"))).toBe("t3os");
    expect(await templateOf(base!(size, "linux"))).toBeUndefined();
  });

  test("t3os is offered only where the provider has it", () => {
    expect(SANDBOX_PROVIDER_IDS.filter((id) => !systemProblem(id, "t3os"))).toEqual(["instabox"]);
    expect(SANDBOX_PROVIDER_IDS.filter((id) => systemProblem(id, "linux"))).toEqual([]);
    expect(systemProblem("agent37", "t3os")).toBe("Agent37 cannot run t3os. Use Instabox for this environment.");
  });

  test("workspaces live on the disk a person pays for", () => {
    const roots = Object.fromEntries(SANDBOX_PROVIDER_IDS.map((id) => [id, SANDBOX_ENTRIES[id].root]));
    expect(roots).toMatchObject({ agent37: "/home/node/t3cloud", instabox: "/data/t3cloud", e2b: "/t3cloud", daytona: "/t3cloud", docker: "/t3cloud" });
  });

  test("Luxor sandboxes last an hour past the last time t3cloud looked", () => {
    const { lifetime, extendLife } = SDK_PROVIDERS.tenki(dummy, 600_000);
    expect(lifetime).toEqual({ timeoutMs: 60 * 60_000 });
    expect(extendLife).toBeFunction();
  });

  test.each([...SANDBOX_PROVIDER_IDS])("%s starts a new environment at a size it offers", (id) => {
    const { limits } = SANDBOX_PROVIDERS[id];
    for (const known of [null, limits]) {
      const size = initialResources(known, id);
      expect(sizeProblem(limits, size, id)).toBeNull();
      expect(size.memoryGb).toBeGreaterThanOrEqual(id === "superserve" ? 4 : 8);
    }
  });
});

describe("sizes", () => {
  test("a provider with fixed sizes gets the smallest one that is big enough", () => {
    expect(offeredSize("upstash", null, { cpus: 4, memoryGb: 8, diskGb: 10 })).toEqual({ cpus: 4, memoryGb: 8, diskGb: 20 });
    expect(offeredSize("upstash", null, { cpus: 2, memoryGb: 16, diskGb: 5 })).toEqual({ cpus: 8, memoryGb: 16, diskGb: 30 });
    expect(offeredSize("upstash", null, { cpus: 32, memoryGb: 64, diskGb: 100 })).toEqual({ cpus: 8, memoryGb: 16, diskGb: 30 });
  });

  test("the account's plan hides the sizes above it", () => {
    const plan = { cpus: 4, memoryGb: 8, diskGb: 32 };
    expect(fixedSizes("freestyle", plan)).toEqual([
      { cpus: 2, memoryGb: 4, diskGb: 16 }, { cpus: 2, memoryGb: 4, diskGb: 32 }, { cpus: 4, memoryGb: 8, diskGb: 32 },
    ]);
    expect(offeredSize("freestyle", plan, { cpus: 16, memoryGb: 32, diskGb: 20 })).toEqual({ cpus: 4, memoryGb: 8, diskGb: 32 });
  });

  test("a disk larger than any keeps the vCPUs and memory that were asked for", () => {
    expect(offeredSize("agent37", null, { cpus: 4, memoryGb: 16, diskGb: 200 })).toEqual({ cpus: 4, memoryGb: 16, diskGb: 100 });
    expect(offeredSize("vercel", null, { cpus: 8, memoryGb: 16, diskGb: 100 })).toEqual({ cpus: 8, memoryGb: 16, diskGb: 64 });
  });

  test("changing the shape keeps the disk when that shape has it", () => {
    const sizes = fixedSizes("agent37", null)!;
    expect(shapesOf(sizes)).toHaveLength(6);
    expect(withShape(sizes, { cpus: 8, memoryGb: 32, diskGb: 0 }, 50)).toEqual({ cpus: 8, memoryGb: 32, diskGb: 50 });
    expect(withShape(sizes, { cpus: 8, memoryGb: 64, diskGb: 0 }, 20)).toEqual({ cpus: 8, memoryGb: 64, diskGb: 50 });
    expect(disksOf(sizes, { cpus: 2, memoryGb: 4, diskGb: 0 })).toEqual([20, 30, 50]);
  });

  test("other providers clamp each part to the account", () => {
    const limits = { cpus: 4, memoryGb: 8, diskGb: 10 };
    expect(offeredSize("daytona", limits, { cpus: 4, memoryGb: 8, diskGb: 10 })).toEqual({ cpus: 4, memoryGb: 8, diskGb: 10 });
    expect(offeredSize("daytona", limits, { cpus: 8, memoryGb: 16, diskGb: 25 })).toEqual(limits);
  });

  test("moving to any provider gives a size its account may run", () => {
    const small = { cpus: 4, memoryGb: 8, diskGb: 25 };
    const from = { provider: "e2b", limits: small } as const;
    for (const provider of SANDBOX_PROVIDER_IDS)
      for (const limits of [null, small])
        for (const size of [initialResources(small, "e2b"), { cpus: 32, memoryGb: 128, diskGb: 256 }, { cpus: 1, memoryGb: 1, diskGb: 5 }])
          expect(sizeProblem(limits ?? SANDBOX_PROVIDERS[provider].limits, movedSize(from, { provider, limits }, size), provider)).toBeNull();
  });

  test("a refusal names the provider and the sizes to pick from", () => {
    const refusal = sizeProblem(SANDBOX_PROVIDERS.upstash.limits, { cpus: 1, memoryGb: 1, diskGb: 5 }, "upstash");
    expect(refusal).toContain("Upstash Box has no sandbox with 1 vCPU");
    expect(refusal).toContain("8 vCPUs and 16 GB of memory with 30 GB of disk");
    expect(sizeProblem(SANDBOX_PROVIDERS.agent37.limits, { cpus: 8, memoryGb: 32, diskGb: 20 }, "agent37"))
      .toContain("Pick one of 30, 50, 100 GB");
  });
});

test("a closed network is refused where the provider cannot keep it closed", () => {
  const limited = (...hosts: string[]) => ({ mode: "limited" as const, hosts });
  expect(networkProblem("freestyle", { mode: "full", hosts: [] })).toBeNull();
  expect(networkProblem("freestyle", limited())).toContain("Freestyle cannot limit");
  expect(networkProblem("daytona", limited("api.example.com"))).toBeNull();
  expect(networkProblem("daytona", limited("*.example.com"))).toContain("exact host names, not *.example.com");
  expect(networkProblem("e2b", limited("*.example.com"))).toBeNull();
});

test("a sandbox URL keeps its own query next to T3's", () => {
  const signed = { url: "https://box.example.com/?token=abc" };
  expect(endpointUrl(signed, "/api/health")).toBe("https://box.example.com/api/health?token=abc");
  expect(endpointUrl(signed, "/ws?wsToken=x")).toBe("https://box.example.com/ws?wsToken=x&token=abc");
  expect(socketUrl({ url: "https://box.example.com/p/3773/" }, "/ws")).toBe("wss://box.example.com/p/3773/ws");
  expect(socketUrl({ url: "http://127.0.0.1:9000" }, "/ws")).toBe("ws://127.0.0.1:9000/ws");
});

describe("the deployment's provider", () => {
  test("E2B is the default and each provider reads its own variables", () => {
    expect(readConfig({ E2B_API_KEY: "e2b_key" })).toMatchObject({ sandboxProvider: "e2b", deploymentCredentials: { e2b: { apiKey: "e2b_key" } } });
    expect(readConfig({ T3CLOUD_SANDBOX: "daytona", E2B_API_KEY: "e2b_key" }).deploymentCredentials).toEqual({ e2b: { apiKey: "e2b_key" }, docker: {} });
    expect(readConfig({ T3CLOUD_SANDBOX: "daytona", DAYTONA_API_KEY: "dtn" }).deploymentCredentials.daytona).toEqual({ apiKey: "dtn" });
    expect(readConfig({ T3CLOUD_SANDBOX: "vercel", VERCEL_TOKEN: "t", VERCEL_TEAM_ID: "team" }).deploymentCredentials.vercel).toBeUndefined();
    expect(readConfig({ T3CLOUD_SANDBOX: "vercel", VERCEL_TOKEN: "t", VERCEL_TEAM_ID: "team", VERCEL_PROJECT_ID: "prj" }).deploymentCredentials.vercel)
      .toEqual({ apiKey: "t", teamId: "team", projectId: "prj" });
    expect(readConfig({ T3CLOUD_SANDBOX: "docker" }).deploymentCredentials.docker).toEqual({});
  });

  test("an unknown provider stops the server with the list of valid ones", () => {
    expect(() => readConfig({ T3CLOUD_SANDBOX: "sandboxer" })).toThrow(/e2b, daytona/);
  });

  test("Docker is refused when anyone may sign up", async () => {
    const env = { T3CLOUD_MASTER_KEY: "a-master-key-for-tests-0123456789abcdef", T3CLOUD_SANDBOX: "docker", T3CLOUD_SIGNUP: "open" };
    await expect(createT3Cloud(readConfig(env))).rejects.toThrow(/docker/i);
  });
});

describe("the bridge to the SDK", () => {
  const account: SandboxAccount = { provider: "daytona", credentials: { apiKey: "secret-key-123456" } };
  const size = { cpus: 2, memoryGb: 4, diskGb: 10 };
  const template = (name: string, allowOut: string[] | null = null) =>
    ({ source: { kind: "template" as const, name }, metadata: { t3cloud: "build" }, network: { allowOut }, resources: size });
  const start = (extra: Partial<SdkBinding> = {}, rules: "daytona" | "freestyle" = "daytona") => {
    const fake = fakeSdkProvider();
    const images = memoryImages();
    const open = () => sandboxGate({
      daytona: {
        label: "Fake",
        root: "/t3cloud",
        open: bridge(rules, () => ({ sandboxes: fake.provider, ...extra })),
      },
    }, images);
    return { fake, gate: open(), open };
  };
  const BUILDER_LABELS = { t3cloudSandbox: "builder-row" };
  const prepare = (gate: ReturnType<typeof sandboxGate>, base = "base-1", builders: string[] = [], system: SandboxSystem = "linux") =>
    gate.prepare(account, base, "0.1.0", size, system, () => undefined, async () => ({ labels: BUILDER_LABELS, made: async (ref) => builders.push(ref) }));
  const refusal = (work: Promise<unknown>) => work.then(() => { throw new Error("it worked"); }, (error: unknown) => error as SandboxError);

  const machine = mkdtempSync(join(tmpdir(), "t3cloud-bridge-"));
  afterAll(() => rmSync(machine, { recursive: true, force: true }));

  test("text and binary files arrive byte for byte, however large", async () => {
    const { fake, gate } = start();
    const ref = await gate.create(account, template(await prepare(gate)));
    writeFileSync(join(machine, "id"), "#!/bin/sh\necho 501\n", { mode: 0o755 });
    writeFileSync(join(machine, "sudo"), '#!/bin/sh\nshift 4\nexec "$@"\n', { mode: 0o755 });
    fake.exec = (command, stdin = "") => {
      const { exitCode, stderr } = Bun.spawnSync(["bash", "-c", command], { stdin: Buffer.from(stdin), env: { ...process.env, PATH: `${machine}:${process.env.PATH}` } });
      return { exitCode, output: String(stderr) };
    };
    const text = "ñ😀\n".repeat(30_000);
    const bytes = Uint8Array.from({ length: 150_001 }, (_, index) => (index * 31) % 256);
    await gate.writeFile(account, ref, join(machine, "a b", "text"), text);
    await gate.writeFile(account, ref, join(machine, "a b", "bytes"), bytes);
    await gate.writeFile(account, ref, join(machine, "a b", "empty"), new Uint8Array());
    expect(readFileSync(join(machine, "a b", "text"), "utf8")).toBe(text);
    expect(readFileSync(join(machine, "a b", "bytes")).equals(bytes)).toBe(true);
    expect(readFileSync(join(machine, "a b", "empty"))).toHaveLength(0);
  });

  test("an image is built once, kept across restarts, and its builder is removed", async () => {
    const { fake, gate, open } = start();
    const builders: string[] = [];
    const name = await prepare(gate, undefined, builders);
    expect(builders).toEqual(["box-1"]);
    expect(fake.created[0]).toMatchObject({ labels: { t3cloud: "image", ...BUILDER_LABELS } });
    expect(fake.sandboxes.size).toBe(0);
    expect(fake.snapshots.size).toBe(1);
    expect(await prepare(open())).toBe(name);
    expect(fake.calls.filter((call) => call === "snapshot")).toHaveLength(1);
    const ref = await gate.create(account, template(name));
    expect(fake.created.at(-1)).toMatchObject({ from: [...fake.snapshots][0], labels: { t3cloud: "build" }, network: "all", ports: [3773] });
    expect(await gate.state(account, ref)).toBe("running");
  });

  test("an image's machine gets its size before anything is installed, and is removed when that fails", async () => {
    const steps: string[] = [];
    const { fake, gate } = start({ resizeBuilder: async (id, { diskGb }) => steps.push(`${id} ${diskGb}`, String(fake.calls.includes("snapshot"))) });
    await prepare(gate);
    expect(steps).toEqual(["box-1 10", "false"]);
    const failing = start({ resizeBuilder: async () => { throw new Error("no room"); } });
    expect((await refusal(prepare(failing.gate))).message).toContain("no room");
    expect(failing.fake.sandboxes.size).toBe(0);
  });

  test("a failed image step leaves no builder and no image", async () => {
    const { fake, gate } = start();
    fake.exec = () => ({ exitCode: 1, output: "npm exploded" });
    expect((await refusal(prepare(gate))).message).toContain("npm exploded");
    expect(fake.sandboxes.size).toBe(0);
    expect(fake.snapshots.size).toBe(0);
  });

  test("an image deleted at the provider is forgotten and built again", async () => {
    const { fake, gate } = start();
    const name = await prepare(gate);
    fake.snapshots.clear();
    expect(await refusal(gate.create(account, template(name)))).toMatchObject({ code: "not_found" });
    await prepare(gate);
    expect(fake.snapshots.size).toBe(1);
    await gate.create(account, template(name));
  });

  test("a replaced image is remembered until its snapshot is really deleted", async () => {
    let refused = true;
    const deleted: string[] = [];
    const { gate } = start({ deleteSnapshot: async (id) => { if (refused) throw new Error("busy"); deleted.push(id); } });
    await prepare(gate, "base-1");
    await prepare(gate, "base-2");
    refused = false;
    await prepare(gate, "base-3");
    expect(deleted).toHaveLength(2);
  });

  const uploading = (forks: "work" | "fail" = "work") => {
    const upload = Promise.withResolvers<void>();
    const parts: { fake?: ReturnType<typeof fakeSdkProvider> } = {};
    const forked: string[] = [];
    const started = start({
      forking: {
        start: async (id) => ({ id: (await parts.fake!.provider.snapshot!(id)).id, saved: upload.promise }),
        untilSaved: () => upload.promise.catch(() => undefined),
        async fork(id, labels) {
          if (forks === "fail") throw new Error("no room for a copy");
          forked.push(id);
          return (await parts.fake!.provider.create({ labels } as never)).id;
        },
      },
    });
    parts.fake = started.fake;
    return { ...started, upload, forked };
  };
  const eventually = async (check: () => boolean) => {
    for (const end = Date.now() + 5_000; !check() && Date.now() < end;) await Bun.sleep(5);
    expect(check()).toBe(true);
  };

  test("while a snapshot uploads its sandboxes are copies of the source, which stays until it is saved", async () => {
    const { fake, gate, upload, forked } = uploading();
    const name = await prepare(gate);
    const build = await gate.create(account, template(name));
    expect(forked).toEqual(["box-1"]);
    const snapshot = await gate.snapshot(account, build);
    const removal = gate.kill(account, build);
    const thread = await gate.create(account, { ...template(name), source: { kind: "snapshot", id: snapshot } });
    expect(forked).toEqual(["box-1", build]);
    expect(await gate.state(account, build)).toBe("running");
    upload.resolve();
    await removal;
    await eventually(() => fake.sandboxes.size === 1);
    expect([...fake.sandboxes.keys()]).toEqual([thread]);
    await gate.create(account, { ...template(name), source: { kind: "snapshot", id: snapshot } });
    expect(fake.created.at(-1)).toMatchObject({ from: snapshot });
    await gate.create(account, template(name));
    expect(forked).toHaveLength(2);
  });

  test("a copy that cannot be made falls back to the snapshot", async () => {
    const { fake, gate, upload } = uploading("fail");
    const name = await prepare(gate);
    await gate.create(account, template(name));
    expect(fake.created.at(-1)).toMatchObject({ from: [...fake.snapshots][0] });
    upload.resolve();
    await eventually(() => fake.sandboxes.size === 1);
  });

  test("a snapshot that could not be saved is deleted, and its image is built again", async () => {
    const { fake, gate, upload } = uploading();
    const name = await prepare(gate);
    upload.reject(new Error("upload lost"));
    await eventually(() => fake.sandboxes.size === 0);
    expect(fake.snapshots.size).toBe(0);
    expect(await refusal(gate.create(account, template(name)))).toMatchObject({ code: "not_found" });
    await prepare(gate);
    expect(fake.calls.filter((call) => call === "snapshot")).toHaveLength(2);
  });

  test("a build that waits for another build's image says so", async () => {
    const { gate } = start();
    const lines: string[][] = [[], []];
    await Promise.all(lines.map((log) => gate.prepare(account, "base-1", "0.1.0", size, "linux", (line) => log.push(line), async () => ({ labels: BUILDER_LABELS, made: async () => undefined }))));
    expect(lines[0]!.join("\n")).toContain("once per system, size and T3 version");
    expect(lines[1]!).toEqual([expect.stringContaining("Waiting for the Fake template")]);
  });

  describe("a command longer than the provider allows", () => {
    const longer = () => {
      const { fake, gate } = start({ longestCommandMs: 1_500 });
      const runs: string[] = [];
      writeFileSync(join(machine, "id"), "#!/bin/sh\necho 501\n", { mode: 0o755 });
      writeFileSync(join(machine, "sudo"), '#!/bin/sh\nshift 4\nexec "$@"\n', { mode: 0o755 });
      const really = (command: string, stdin = "") => {
        runs.push(command);
        const { exitCode, stdout } = Bun.spawnSync(["bash", "-c", command], { stdin: Buffer.from(stdin), env: { ...process.env, PATH: `${machine}:${process.env.PATH}` } });
        return { exitCode, stdout: String(stdout) };
      };
      return { fake, gate, runs, really };
    };

    test("takes one call when it ends in time", async () => {
      const { fake, gate, runs, really } = longer();
      const ref = await gate.create(account, template(await prepare(gate)));
      fake.exec = really;
      expect(await gate.exec(account, ref, "echo hola; exit 4", { timeoutMs: 60_000 })).toMatchObject({ exitCode: 4, stdout: "hola\n" });
      expect(runs).toHaveLength(1);
    });

    test("is followed again after a call ends or its connection is lost", async () => {
      const { fake, gate, really } = longer();
      const ref = await gate.create(account, template(await prepare(gate)));
      let calls = 0;
      fake.exec = (command, stdin) => {
        const answer = really(command, stdin);
        return ++calls === 1 ? { ...answer, exitCode: null } : answer;
      };
      expect(await gate.exec(account, ref, "echo one; sleep 2; echo two; exit 6", { timeoutMs: 60_000 })).toMatchObject({ exitCode: 6, stdout: "one\ntwo\n" });
      expect(calls).toBeGreaterThan(2);
    });

    test("is stopped when its time is over", async () => {
      const { fake, gate, really } = longer();
      const ref = await gate.create(account, template(await prepare(gate)));
      fake.exec = really;
      const marker = join(machine, "too-late");
      expect(await refusal(gate.exec(account, ref, `sleep 5; touch ${marker}`, { timeoutMs: 2_000 }))).toMatchObject({ code: "timeout" });
      await Bun.sleep(3_500);
      expect(await Bun.file(marker).exists()).toBe(false);
    }, 15_000);
  });

  test("a sandbox that fails to finish starting is removed", async () => {
    const working = start();
    const name = await prepare(working.gate);
    let ready = true;
    const { fake, gate } = start({ afterCreate: async () => { if (!ready) throw new Error("no disk"); } });
    await prepare(gate);
    ready = false;
    expect((await refusal(gate.create(account, template(name)))).message).toContain("no disk");
    expect(fake.sandboxes.size).toBe(0);
  });

  test("a command that times out never removes the sandbox", async () => {
    const { fake, gate } = start();
    const ref = await gate.create(account, template(await prepare(gate)));
    fake.exec = () => ({ exitCode: null, timedOut: true });
    expect(await refusal(gate.exec(account, ref, "sleep 100", { timeoutMs: 1000 }))).toMatchObject({ code: "timeout", sandboxId: ref });
    fake.exec = () => ({ exitCode: null });
    expect(await refusal(gate.exec(account, ref, "true"))).toMatchObject({ code: "outcome_unknown" });
    expect(fake.sandboxes.has(ref)).toBe(true);
  });

  test("a network the provider cannot enforce never starts a sandbox", async () => {
    const names = start();
    const name = await prepare(names.gate);
    const before = names.fake.created.length;
    expect((await refusal(names.gate.create(account, template(name, ["*.npmjs.org"])))).message).toContain("not *.npmjs.org");
    await names.gate.create(account, template(name, ["github.com"]));
    expect(names.fake.created.at(-1)).toMatchObject({ network: { allow: ["github.com"] } });
    expect(names.fake.created).toHaveLength(before + 1);
    const open = start({}, "freestyle");
    await prepare(open.gate);
    const created = open.fake.created.length;
    expect((await refusal(open.gate.create(account, template(name, [])))).message).toContain("cannot limit");
    expect(open.fake.created).toHaveLength(created);
  });

  test("pausing, resuming and removing twice are harmless", async () => {
    const { fake, gate } = start();
    const ref = await gate.create(account, template(await prepare(gate)));
    await gate.pause(account, ref);
    await gate.pause(account, ref);
    expect(await gate.state(account, ref)).toBe("paused");
    await gate.resume(account, ref);
    await gate.resume(account, ref);
    expect(await gate.state(account, ref)).toBe("running");
    expect(fake.calls.filter((call) => call === "pause" || call === "resume")).toEqual(["pause", "resume"]);
    await gate.kill(account, ref);
    await gate.kill(account, ref);
    expect(await gate.state(account, ref)).toBe("gone");
  });

  test("an error never shows the key", async () => {
    const { fake, gate } = start();
    fake.fail = Object.assign(new Error("bad key secret-key-123456"), { status: 401 });
    const error = await refusal(gate.list(account));
    expect(error).toMatchObject({ code: "auth", provider: "Daytona" });
    expect(error.message).toBe("Daytona: bad key [redacted]");
  });
});
