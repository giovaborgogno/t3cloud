import { boat as provider } from "@opencoredev/sandbox-sdk/boat";
import type { CreateInput } from "@opencoredev/sandbox-sdk/provider";
import { SANDBOX_PROVIDERS } from "@t3cloud/contract";
import type { ListedSandbox, SandboxResources, SandboxState } from "./adapter.ts";
import type { OpenSdk } from "./bridge.ts";
import { SandboxError } from "./errors.ts";

interface Machine {
  readonly id: string;
  readonly state: string;
  readonly createdAt: string;
  readonly error?: string | null;
  readonly labels?: Record<string, string>;
  readonly dataExpiredAt?: string | null;
  readonly stop?: { readonly status: string; readonly error?: string | null } | null;
}

interface Limits {
  readonly machineTypes?: readonly { readonly type: string; readonly available: boolean }[];
  readonly features?: readonly { readonly key: string; readonly label: string; readonly available: boolean }[];
}

interface Page {
  readonly sandboxes: readonly Machine[];
  readonly pageInfo?: { readonly hasMore?: boolean; readonly nextCursor?: string | null };
}

const { name: LABEL, sizes, limits: LARGEST } = SANDBOX_PROVIDERS.boat;
const TYPES = ["small", "default", "large", "xlarge"] as const;
const READY = new Set(["ready", "idle", "running"]);
const STARTING = new Set(["init", "provisioning", "provisioned", "cloning"]);
const EXACT_STOPS = "sudo touch /etc/boat-exact-stop";
const START_MS = 5 * 60_000;
const STOP_MS = 10 * 60_000;
const SAVE_MS = 30 * 60_000;
const POLL_MS = 1_000;
const CREATE_ATTEMPTS = 3;
const TRANSIENT = new Set(["timeout", "unavailable"]);

const failure = (message: string, sandboxId?: string) =>
  new SandboxError(`${LABEL}: ${message}`, { code: "provider", provider: LABEL, ...(sandboxId ? { sandboxId } : {}) });

const typeOf = (size: CreateInput["size"]) =>
  typeof size === "object" ? (TYPES[sizes!.findIndex(({ cpus }) => cpus >= size.cpu)] ?? "xlarge") : "default";

export function boatState({ state, dataExpiredAt }: Pick<Machine, "state" | "dataExpiredAt">): SandboxState {
  if (state === "cancelled" || dataExpiredAt) return "gone";
  return READY.has(state) || STARTING.has(state) ? "running" : "paused";
}

export function boatLimits({ machineTypes }: Limits): SandboxResources {
  if (!machineTypes?.length) return LARGEST;
  const largest = TYPES.findLastIndex((type) => machineTypes.some((machine) => machine.type === type && machine.available));
  return sizes![Math.max(0, largest)]!;
}

async function until<T>(read: () => Promise<T | null>, withinMs: number, late: () => SandboxError) {
  const deadline = Date.now() + withinMs;
  for (;;) {
    const found = await read();
    if (found !== null) return found;
    if (Date.now() > deadline) throw late();
    await Bun.sleep(POLL_MS);
  }
}

export const boat: OpenSdk = ({ apiKey }, pauseAfterMs) => {
  const sandboxes = provider({ apiKey: apiKey! });
  const { api } = sandboxes;
  const ttlSeconds = Math.ceil(pauseAfterMs / 1000);

  const machine = async (sandboxId: string) =>
    (await api.request<{ sandbox: Machine }>("GET", "/sandboxes/{sandboxId}", { params: { sandboxId } })).sandbox;

  const keepFor = (sandboxId: string, seconds: number) =>
    api.request("PATCH", "/sandboxes/{sandboxId}", { params: { sandboxId }, body: { ttlSeconds: seconds, extendOnly: true } });

  const ready = (id: string) => until(async () => {
    const { state, error } = await machine(id);
    if (READY.has(state)) return state;
    if (STARTING.has(state)) return null;
    throw failure(`the sandbox did not start: it is ${state}${error ? ` (${error})` : ""}.`, id);
  }, START_MS, () => failure("the sandbox did not start in time.", id));

  const requireSavedSnapshots = async () => {
    const { features = [] } = await api.request<Limits>("GET", "/limits", { query: { include: "features" } });
    const saved = features.find(({ key, label }) => /saved ?snapshot/i.test(`${key} ${label}`));
    if (saved?.available === false)
      throw new SandboxError(`${LABEL}: this account's plan cannot save snapshots, and t3cloud keeps every environment as one. That needs the $100 plan or higher.`, {
        code: "quota", provider: LABEL,
      });
  };

  const deleteSnapshot = (name: string) => api.request("DELETE", "/saved-snapshots/{name}", { params: { name } });

  return {
    sandboxes: {
      ...sandboxes,
      async create({ from, labels, size }) {
        if (from === undefined) await requireSavedSnapshots();
        const request = {
          headers: { "Idempotency-Key": crypto.randomUUID() },
          body: {
            ...(from === undefined ? {} : { from, keepFiles: true }),
            type: typeOf(size), labels, ttlSeconds, noEnv: true, visibility: "private", setupScript: EXACT_STOPS,
          },
        };
        for (let attempt = 1; ; attempt++) {
          try {
            const { sandbox } = await api.request<{ sandbox: Machine }>("POST", "/sandboxes", request);
            return { id: sandbox.id, labels: { ...labels }, state: "running", createdAt: Date.parse(sandbox.createdAt) };
          } catch (error) {
            if (attempt === CREATE_ATTEMPTS || !TRANSIENT.has((error as { code: string }).code)) throw error;
            await Bun.sleep(POLL_MS);
          }
        }
      },
      async snapshot(sandboxId) {
        const name = `t3cloud-${crypto.randomUUID()}`;
        await keepFor(sandboxId, SAVE_MS / 1000);
        await api.request("POST", "/saved-snapshots", { body: { sandboxId, name, exact: true } });
        try {
          await until(async () => {
            const { snapshot } = await api.request<{ snapshot: { status: string; error?: string } }>("GET", "/saved-snapshots/{name}", { params: { name } });
            if (snapshot.status === "failed") throw failure(`the snapshot was not saved: ${snapshot.error ?? "no reason given"}.`, sandboxId);
            return snapshot.status === "ready" ? true : null;
          }, SAVE_MS, () => failure("the snapshot was not saved in time.", sandboxId));
        } catch (error) {
          await deleteSnapshot(name).catch(() => undefined);
          throw error;
        }
        return { id: name };
      },
    },
    sizeOnRestore: true,
    limits: async () => boatLimits(await api.request<Limits>("GET", "/limits")),
    afterCreate: async (id) => void (await ready(id)),
    state: async (id) => boatState(await machine(id)),
    async pause(sandboxId) {
      await api.request("POST", "/sandboxes/{sandboxId}/stop", { params: { sandboxId }, body: { exact: true } });
      await until(async () => {
        const { state, stop } = await machine(sandboxId);
        if (state === "archived") return state;
        if (stop?.status === "failed") throw failure(`the sandbox did not stop: ${stop.error ?? "no reason given"}.`, sandboxId);
        return null;
      }, STOP_MS, () => failure("the sandbox did not stop in time.", sandboxId));
    },
    async resume(sandboxId) {
      await until(async () => ((await machine(sandboxId)).state === "archiving" ? null : true), STOP_MS, () => failure("the sandbox did not finish stopping in time.", sandboxId));
      await api.request("POST", "/sandboxes/{sandboxId}/resume", { params: { sandboxId }, body: { ttlSeconds } });
      await ready(sandboxId);
    },
    keepRunning: (sandboxId) => keepFor(sandboxId, ttlSeconds),
    deleteSnapshot,
    async list() {
      const listed: ListedSandbox[] = [];
      let cursor: string | undefined;
      do {
        const { sandboxes: page, pageInfo } = await api.request<Page>("GET", "/sandboxes", { query: { limit: 200, cursor } });
        for (const found of page)
          if (found.labels?.t3cloud) listed.push({ ref: found.id, metadata: found.labels, state: boatState(found) });
        cursor = (pageInfo?.hasMore && pageInfo.nextCursor) || undefined;
      } while (cursor);
      return listed;
    },
  };
};
