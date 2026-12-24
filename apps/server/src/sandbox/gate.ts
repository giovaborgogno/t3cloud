import { createHash } from "node:crypto";
import { imageName, sandboxImage } from "./image.ts";
import type { ExecResult, SandboxAccount, SandboxProvider, SandboxResources } from "./provider.ts";
import type { AdapterOptions, SandboxAdapter } from "./sdk/adapter.ts";

export interface GateEntry {
  readonly label: string;
  readonly root: (ref: string) => string;
  readonly open: (options: AdapterOptions) => SandboxAdapter;
}

export type GateEntries = Partial<Record<SandboxAccount["provider"], GateEntry>>;

interface Opened {
  readonly label: string;
  readonly adapter: SandboxAdapter;
  readonly images: Map<string, Promise<string>>;
  limits: { readonly value: Promise<SandboxResources>; readonly expires: number } | null;
}

const PAUSE_AFTER_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 10 * 60_000;
const LIMITS_TTL_MS = 10 * 60_000;
const MAX_OUTPUT_CHARS = 16 * 1024 * 1024;

export function sandboxGate(entries: GateEntries): SandboxProvider {
  const accounts = new Map<string, Opened>();

  const entryFor = (account: SandboxAccount) => {
    const entry = entries[account.provider];
    if (!entry) throw new Error(`This t3cloud has no ${account.provider} sandboxes.`);
    return entry;
  };

  const opened = (account: SandboxAccount) => {
    const key = `${account.provider}:${createHash("sha256").update(account.apiKey).digest("hex")}`;
    const known = accounts.get(key);
    if (known) return known;
    const { label, open } = entryFor(account);
    const fresh: Opened = {
      label, adapter: open({ apiKey: account.apiKey, pauseAfterMs: PAUSE_AFTER_MS }), images: new Map(), limits: null,
    };
    accounts.set(key, fresh);
    return fresh;
  };
  const adapterOf = (account: SandboxAccount) => opened(account).adapter;

  return {
    root: (account, ref) => entryFor(account).root(ref),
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
    async prepare(account, base, t3Version, resources, log) {
      const { adapter, images, label } = opened(account);
      const name = imageName(base, resources);
      const known = images.get(name);
      if (known) return known;
      const ensure = (async () => {
        if (await adapter.hasImage(name)) return name;
        log(
          `Building the ${label} template ${name} (${resources.cpus} vCPUs, ${resources.memoryGb} GB memory, ${resources.diskGb} GB free disk) in this ${label} account. This happens once per size.`,
        );
        await adapter.buildImage(sandboxImage(base, t3Version, resources), log);
        log(`${label} template ${name} is ready`);
        return name;
      })();
      images.set(name, ensure);
      ensure.catch(() => images.delete(name));
      return ensure;
    },
    async create(account, spec) {
      return adapterOf(account).create({ source: spec.source, labels: spec.metadata, allowOut: spec.network.allowOut });
    },
    async exec(account, ref, command, options = {}): Promise<ExecResult> {
      const output = { stdout: "", stderr: "" };
      const exitCode = await adapterOf(account).run(ref, {
        command,
        root: options.root ?? false,
        timeoutMs: options.timeoutMs ?? COMMAND_TIMEOUT_MS,
        onOutput: (stream, chunk) => {
          if (output[stream].length < MAX_OUTPUT_CHARS) output[stream] += chunk;
          options.onOutput?.(chunk);
        },
      });
      return { exitCode, ...output };
    },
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
      const { url, headers } = await adapterOf(account).preview(ref, port);
      return { http: url, ws: url.replace(/^http/, "ws"), headers };
    },
    list: async (account) => adapterOf(account).list(),
  };
}
