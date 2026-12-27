import { describeSize } from "@t3cloud/contract";
import { imageName, sandboxImage } from "./image.ts";
import { memoryImages, type ImageStores } from "./image-store.ts";
import { accountFingerprint, type ExecResult, type SandboxAccount, type SandboxProvider, type SandboxResources } from "./provider.ts";
import type { AdapterOptions, SandboxAdapter } from "./sdk/adapter.ts";
import { isNotFound } from "./sdk/errors.ts";

export interface GateEntry {
  readonly label: string;
  readonly root: string | ((ref: string) => string);
  readonly open: (options: AdapterOptions) => SandboxAdapter;
}

export type GateEntries = Partial<Record<SandboxAccount["provider"], GateEntry>>;

interface Opened {
  readonly label: string;
  readonly adapter: SandboxAdapter;
  readonly images: Map<string, Promise<string>>;
  readonly missing: Map<string, Promise<boolean>>;
  limits: { readonly value: Promise<SandboxResources>; readonly expires: number } | null;
}

const PAUSE_AFTER_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 9 * 60_000;
const LIMITS_TTL_MS = 10 * 60_000;
const MAX_OUTPUT_CHARS = 16 * 1024 * 1024;

export function sandboxGate(entries: GateEntries, stores: ImageStores = memoryImages()): SandboxProvider {
  const accounts = new Map<string, Opened>();

  const entryFor = (account: SandboxAccount) => {
    const entry = entries[account.provider];
    if (!entry) throw new Error(`This t3cloud has no ${account.provider} sandboxes.`);
    return entry;
  };

  const opened = (account: SandboxAccount) => {
    const key = accountFingerprint(account);
    const known = accounts.get(key);
    if (known) return known;
    const { label, open } = entryFor(account);
    const fresh: Opened = {
      label,
      adapter: open({ credentials: account.credentials, pauseAfterMs: PAUSE_AFTER_MS, images: stores(key) }),
      images: new Map(),
      missing: new Map(),
      limits: null,
    };
    accounts.set(key, fresh);
    return fresh;
  };
  const adapterOf = (account: SandboxAccount) => opened(account).adapter;

  return {
    root(account, ref) {
      const { root } = entryFor(account);
      return typeof root === "string" ? root : root(ref);
    },
    async limits(account) {
      const session = opened(account);
      if (session.limits && session.limits.expires > Date.now()) return session.limits.value;
      const reading = { value: session.adapter.limits(), expires: Date.now() + LIMITS_TTL_MS };
      session.limits = reading;
      reading.value.catch(() => {
        if (session.limits === reading) session.limits = null;
      });
      return reading.value;
    },
    async prepare(account, base, t3Version, resources, system, log, planBuilder) {
      const { adapter, images, missing, label } = opened(account);
      const { root } = entryFor(account);
      const name = imageName(base, resources, system);
      const known = images.get(name);
      if (known) {
        void missing.get(name)?.then((building) => {
          if (building) log(`Waiting for the ${label} template ${name}, which another build is making`);
        });
        return known;
      }
      const ensure = (async () => {
        const present = adapter.hasImage(name);
        missing.set(name, present.then((found) => !found, () => false));
        if (await present) return name;
        log(
          `Building the ${label} template ${name} (${describeSize(resources)}) in this ${label} account. This happens once per system, size and T3 version.`,
        );
        await adapter.buildImage(sandboxImage(base, t3Version, resources, system, typeof root === "string" ? root : undefined), log, planBuilder);
        log(`${label} template ${name} is ready`);
        return name;
      })();
      images.set(name, ensure);
      ensure.catch(() => images.delete(name)).finally(() => missing.delete(name));
      return ensure;
    },
    async create(account, spec) {
      const { adapter, images } = opened(account);
      try {
        return await adapter.create({
          source: spec.source, resources: spec.resources, labels: spec.metadata, allowOut: spec.network.allowOut,
        });
      } catch (error) {
        if (spec.source.kind === "template" && isNotFound(error)) images.delete(spec.source.name);
        throw error;
      }
    },
    async exec(account, ref, command, options = {}): Promise<ExecResult> {
      const output = { stdout: "", stderr: "" };
      const exitCode = await adapterOf(account).run(ref, {
        command,
        root: options.root ?? false,
        timeoutMs: options.timeoutMs ?? COMMAND_TIMEOUT_MS,
        ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
        onOutput: (stream, chunk) => {
          if (output[stream].length < MAX_OUTPUT_CHARS) output[stream] += chunk;
          options.onOutput?.(chunk);
        },
      });
      return { exitCode, ...output };
    },
    inputChars: (account) => adapterOf(account).inputChars ?? 0,
    spawn: async (account, ref, command) => adapterOf(account).start(ref, command),
    writeFile: async (account, ref, path, content) => adapterOf(account).writeFile(ref, path, content),
    snapshot: async (account, ref) => adapterOf(account).snapshot(ref),
    deleteSnapshot: async (account, id) => adapterOf(account).deleteSnapshot(id),
    pause: async (account, ref) => adapterOf(account).pause(ref),
    resume: async (account, ref) => adapterOf(account).resume(ref),
    kill: async (account, ref) => adapterOf(account).destroy(ref),
    state: async (account, ref) => adapterOf(account).state(ref),
    keepAlive: async (account, ref) => adapterOf(account).keepRunning(ref),
    async endpoint(account, ref, port) {
      return adapterOf(account).preview(ref, port);
    },
    list: async (account) => adapterOf(account).list(),
  };
}
