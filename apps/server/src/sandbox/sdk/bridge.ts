import type { CreateInput, Provider } from "@opencoredev/sandbox-sdk/provider";
import { networkProblem, SANDBOX_PROVIDERS, type SandboxProviderId, type SandboxSystem } from "@t3cloud/contract";
import { kindOfImage } from "../image.ts";
import { shellQuote } from "../shell-quote.ts";
import { whileActive } from "./activity.ts";
import type {
  AdapterOptions, CommandInput, Credentials, SandboxAdapter, SandboxImage, SandboxPreview, SandboxResources, SandboxState, StoredImage,
} from "./adapter.ts";
import { codeOfVendorError, ignoreMissing, isNotFound, SandboxError, type SandboxErrorCode } from "./errors.ts";
import { followJob, jobState, killJob, startJob, STILL_RUNNING } from "./follow.ts";
import { asRoot, asSandboxUser, PREPARE_BASE } from "./user.ts";

type SdkProvider = Pick<
  Provider,
  "create" | "connect" | "list" | "destroy" | "exec" | "previewUrl" | "snapshot" | "deleteSnapshot" | "pause" | "resume"
>;

export interface NativeImages {
  has(name: string): Promise<boolean>;
  build(image: SandboxImage, onLog: (line: string) => void): Promise<void>;
  sandboxesFrom(name: string): SdkProvider;
}

export interface StartedSnapshot {
  readonly id: string;
  readonly saved: Promise<unknown>;
}

export interface ForkingSnapshots {
  start(id: string): Promise<StartedSnapshot>;
  untilSaved(sandboxId: string): Promise<void>;
  fork(sandboxId: string, labels: Record<string, string>): Promise<string>;
}

export interface SdkBinding {
  readonly sandboxes: SdkProvider;
  readonly base?: (resources: SandboxResources, system: SandboxSystem) => SdkProvider;
  readonly limits?: () => Promise<SandboxResources>;
  readonly size?: (resources: SandboxResources) => CreateInput["size"];
  readonly sizeOnRestore?: boolean;
  readonly resizeBuilder?: (id: string, resources: SandboxResources) => Promise<unknown>;
  readonly lifetime?: Pick<CreateInput, "idleTimeoutMs" | "timeoutMs">;
  readonly longestCommandMs?: number;
  readonly images?: NativeImages;
  readonly afterCreate?: (id: string, resources: SandboxResources) => Promise<void>;
  readonly state?: (id: string) => Promise<SandboxState>;
  readonly pause?: (id: string) => Promise<void>;
  readonly resume?: (id: string) => Promise<void>;
  readonly keepRunning?: (id: string) => Promise<unknown>;
  readonly extendLife?: (id: string) => Promise<unknown>;
  readonly forking?: ForkingSnapshots;
  readonly deleteSnapshot?: (snapshotId: string) => Promise<unknown>;
  readonly previewHeaders?: Readonly<Record<string, string>>;
  readonly list?: () => ReturnType<SandboxAdapter["list"]>;
}

export type OpenSdk = (credentials: Credentials, pauseAfterMs: number) => SdkBinding;

export const T3_PORT = 3773;

const QUICK_COMMAND_MS = 60_000;
const NPM_CACHE = "/var/tmp/.t3cloud-npm";
const IMAGE_STEP_MS = 30 * 60_000;
const INPUT_CHARS = 60_000;
const WRITE_CHUNK = new RegExp(`[^]{1,${INPUT_CHARS}}`, "gu");
const FOLLOW_GRACE_MS = 30_000;
const LOST_CONNECTIONS = 3;
const RECONNECT_MS = 1_000;

const CODES: Record<string, SandboxErrorCode> = {
  auth: "auth",
  not_found: "not_found",
  quota: "quota",
  unavailable: "unavailable",
  unsupported: "invalid_argument",
  invalid_argument: "invalid_argument",
  timeout: "timeout",
  aborted: "aborted",
  outcome_unknown: "outcome_unknown",
};

const isConnectionLoss = (error: unknown) => error instanceof SandboxError && ["unavailable", "outcome_unknown", "timeout"].includes(error.code);

export const stateOf = (state: "running" | "paused" | "stopped"): SandboxState => (state === "running" ? "running" : "paused");

export const exactSize = ({ cpus, memoryGb, diskGb }: SandboxResources) => ({ cpu: cpus, memoryMb: memoryGb * 1024, diskGb });

export const sizeWithoutDisk = ({ cpus, memoryGb }: SandboxResources) => ({ cpu: cpus, memoryMb: memoryGb * 1024 });

function lineReader(onLine: (line: string) => void) {
  let rest = "";
  return {
    write(chunk: string) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) onLine(line);
    },
    end() {
      if (rest.trim()) onLine(rest);
      rest = "";
    },
  };
}

export function bridge(providerId: SandboxProviderId, open: OpenSdk) {
  return (options: AdapterOptions): SandboxAdapter => {
    const { name: label, limits, network: hostRules } = SANDBOX_PROVIDERS[providerId];
    const secrets = Object.values(options.credentials).filter((value) => value.length >= 8);
    const binding = open(options.credentials, options.pauseAfterMs);
    const { sandboxes, base = () => sandboxes, size = exactSize } = binding;

    const uploads = new Map<string, { readonly source: string; readonly saved: Promise<boolean> }>();
    const unsavedImages = new Map<string, StoredImage>();

    const failure = (code: SandboxErrorCode, message: string, sandboxId?: string) =>
      new SandboxError(`${label}: ${message}`, { code, provider: label, ...(sandboxId ? { sandboxId } : {}) });

    const translate = (error: unknown, sandboxId?: string) => {
      if (error instanceof SandboxError) return error;
      const { code, message } = error as { code?: unknown; message?: unknown };
      let text = typeof message === "string" ? message : String(error);
      for (const secret of secrets) text = text.replaceAll(secret, "[redacted]");
      return failure((typeof code === "string" && CODES[code]) || codeOfVendorError(error) || "provider", text, sandboxId);
    };

    const guard = async <T>(work: () => Promise<T>, sandboxId?: string) => {
      try {
        return await work();
      } catch (error) {
        throw translate(error, sandboxId);
      }
    };

    const state = (id: string) =>
      guard(async () => (binding.state ? binding.state(id) : stateOf((await sandboxes.connect(id)).state)), id).catch((error): SandboxState => {
        ignoreMissing(error);
        return "gone";
      });

    const network = (allowOut: readonly string[] | null): CreateInput["network"] => {
      if (allowOut === null) return "all";
      const refusal = networkProblem(providerId, { mode: "limited", hosts: allowOut });
      if (refusal) throw new SandboxError(refusal, { code: "invalid_argument", provider: label });
      return { allow: [...allowOut] };
    };

    const execute = async (provider: SdkProvider, id: string, command: string, input: Omit<CommandInput, "command" | "root">) => {
      const result = await guard(() => provider.exec(id, {
        command,
        cwd: "/",
        env: {},
        timeoutMs: input.timeoutMs,
        streaming: true,
        ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
        onChunk: ({ stream, text }) => input.onOutput(stream, text),
      }), id);
      if (result.timedOut) throw failure("timeout", `the command did not finish within ${Math.round(input.timeoutMs / 1000)} seconds.`, id);
      if (result.exitCode === null) throw failure("outcome_unknown", "the connection to the sandbox ended before the command reported how it finished.", id);
      return result.exitCode;
    };

    const capture = async (provider: SdkProvider, id: string, command: string, timeoutMs = QUICK_COMMAND_MS, stdin?: string) => {
      const output = { stdout: "", stderr: "" };
      const exitCode = await execute(provider, id, command, {
        timeoutMs, onOutput: (stream, chunk) => void (output[stream] += chunk), ...(stdin === undefined ? {} : { stdin }),
      });
      if (exitCode !== 0) throw failure("provider", `a setup command failed with exit code ${exitCode}: ${(output.stderr || output.stdout).trim().slice(-2000)}`, id);
      return output.stdout;
    };

    const keepRunning = (id: string) => guard(async () => {
      await binding.extendLife?.(id);
      if (binding.keepRunning) await binding.keepRunning(id);
      else await capture(sandboxes, id, "true");
    }, id);

    const wrap = ({ command, root, timeoutMs }: Pick<CommandInput, "command" | "root" | "timeoutMs">) =>
      (root ? asRoot : asSandboxUser)(command, timeoutMs);

    const detached = async (provider: SdkProvider, id: string, input: CommandInput, longestMs: number) => {
      const dir = `/tmp/.t3cloud-${crypto.randomUUID()}`;
      const as = (script: string, timeoutMs = QUICK_COMMAND_MS) => wrap({ command: script, root: input.root, timeoutMs });
      const deadline = Date.now() + input.timeoutMs;
      const read = { stdout: 0, stderr: 0 };
      const onOutput: CommandInput["onOutput"] = (stream, chunk) => {
        read[stream] += Buffer.byteLength(chunk);
        input.onOutput(stream, chunk);
      };
      let started = false;
      for (let lost = 0; ;) {
        const forMs = Math.max(1_000, Math.min(longestMs - FOLLOW_GRACE_MS, deadline - Date.now()));
        const before = read.stdout + read.stderr;
        const script = [...(started ? [] : [`{ ${startJob(dir)}; } || exit 1`]), followJob(dir, read, forMs)].join("\n");
        const exitCode = await execute(provider, id, as(script, forMs + FOLLOW_GRACE_MS), {
          timeoutMs: forMs + FOLLOW_GRACE_MS, onOutput, ...(started ? {} : { stdin: input.command }),
        }).catch((error: unknown) => {
          if (!isConnectionLoss(error)) throw error;
          return null;
        });
        if (exitCode !== null && exitCode !== STILL_RUNNING) return exitCode;
        started = true;
        lost = exitCode === null && read.stdout + read.stderr === before ? lost + 1 : 0;
        if (lost) await Bun.sleep(RECONNECT_MS);
        const state = await capture(provider, id, as(jobState(dir))).then((answer) => answer.trim(), (error: unknown) => {
          if (!isConnectionLoss(error)) throw error;
          return "running";
        });
        if (state === "gone") throw failure("outcome_unknown", "the connection to the sandbox ended before the command reported how it finished.", id);
        if (state === String(STILL_RUNNING) && exitCode !== null) {
          await capture(provider, id, as(`rm -rf ${dir}`));
          return STILL_RUNNING;
        }
        if (/^\d+$/.test(state) && lost < LOST_CONNECTIONS) continue;
        if (Date.now() >= deadline || lost >= LOST_CONNECTIONS) {
          await capture(provider, id, as(killJob(dir))).catch(() => undefined);
          if (lost >= LOST_CONNECTIONS) throw failure("unavailable", "the connection to the sandbox kept ending while a command ran.", id);
          throw failure("timeout", `the command did not finish within ${Math.round(input.timeoutMs / 1000)} seconds.`, id);
        }
      }
    };

    const command = (provider: SdkProvider, id: string, input: CommandInput) =>
      whileActive(() => keepRunning(id), () =>
        binding.longestCommandMs !== undefined && input.timeoutMs > binding.longestCommandMs
          ? detached(provider, id, input, binding.longestCommandMs)
          : execute(provider, id, wrap(input), input));

    const snapshot = async (provider: SdkProvider, id: string) => {
      await capture(provider, id, "sync");
      if (!binding.forking) return (await guard(() => provider.snapshot!(id), id)).id;
      const { id: snapshotId, saved } = await guard(() => binding.forking!.start(id), id);
      uploads.set(snapshotId, {
        source: id,
        saved: saved.then(() => true, async (error) => {
          console.error(`[t3cloud] ${label} could not save a snapshot, so what started from it is built again`, translate(error, id));
          await deleteSnapshot(snapshotId).catch(() => undefined);
          return false;
        }).finally(() => uploads.delete(snapshotId)),
      });
      return snapshotId;
    };

    const deleteSnapshot = (snapshotId: string) => guard(async () => {
      if (binding.deleteSnapshot) await binding.deleteSnapshot(snapshotId);
      else await sandboxes.deleteSnapshot!(snapshotId);
    }).catch(ignoreMissing);

    const destroy = (id: string) => guard(async () => {
      await binding.forking?.untilSaved(id);
      await sandboxes.destroy(id);
    }, id).catch(ignoreMissing);

    const forkWhileSaving = async (snapshotId: string, labels: Record<string, string>) => {
      const upload = uploads.get(snapshotId);
      if (!upload) return null;
      return guard(() => binding.forking!.fork(upload.source, labels), upload.source).catch(() => null);
    };

    const start = async (provider: SdkProvider, input: CreateInput, resources: SandboxResources) => {
      const { id } = await guard(() => provider.create({ ports: [T3_PORT], ...binding.lifetime, ...input }));
      try {
        await guard(async () => binding.afterCreate?.(id, resources), id);
        return id;
      } catch (error) {
        await destroy(id).catch(() => undefined);
        throw error;
      }
    };

    const findImage = async (name: string): Promise<StoredImage | null> =>
      unsavedImages.get(name) ?? (await options.images.list()).find((image) => image.name === name) ?? null;

    const dropReplacedImages = async (name: string) => {
      const kind = kindOfImage(name);
      for (const image of await options.images.list()) {
        if (image.name === name || !kind || kindOfImage(image.name) !== kind) continue;
        await deleteSnapshot(image.snapshotId).then(() => options.images.forget(image.name)).catch(() => undefined);
      }
    };

    const keepImage = async (image: StoredImage) => {
      await options.images.save(image);
      await dropReplacedImages(image.name).catch(() => undefined);
    };

    return {
      inputChars: INPUT_CHARS,
      limits: async () => (binding.limits ? guard(binding.limits) : limits),
      hasImage: async (name) => (binding.images ? guard(() => binding.images!.has(name)) : (await findImage(name)) !== null),
      async buildImage(image, onLog, planBuilder) {
        if (binding.images) return guard(() => binding.images!.build(image, onLog));
        const bases = base(image.resources, image.system);
        const { labels, made: recordBuilder } = await planBuilder();
        const id = await start(bases, { labels: { t3cloud: "image", ...labels }, network: "all", size: size(image.resources) }, image.resources);
        let uploading: Promise<boolean> | undefined;
        try {
          await recordBuilder(id);
          await guard(async () => binding.resizeBuilder?.(id, image.resources), id);
          for (const step of [{ command: PREPARE_BASE, root: true }, ...image.steps, { command: `rm -rf ${NPM_CACHE}`, root: true }]) {
            const lines = lineReader(onLog);
            const tail: string[] = [];
            const exitCode = await command(bases, id, {
              command: step.root ? `export npm_config_cache=${NPM_CACHE}\n${step.command}` : step.command,
              root: step.root,
              timeoutMs: IMAGE_STEP_MS,
              onOutput: (_, chunk) => {
                lines.write(chunk);
                tail.push(chunk);
                if (tail.length > 40) tail.shift();
              },
            });
            lines.end();
            if (exitCode !== 0) throw failure("provider", `a step of the sandbox image failed with exit code ${exitCode}: ${tail.join("").trim().slice(-1500)}`, id);
          }
          const made = { name: image.name, snapshotId: await snapshot(bases, id) };
          uploading = uploads.get(made.snapshotId)?.saved;
          if (!uploading) return await keepImage(made);
          unsavedImages.set(image.name, made);
          void uploading
            .then((saved) => (saved ? keepImage(made) : undefined))
            .catch((error) => console.error("[t3cloud] could not record a sandbox image", error))
            .finally(() => {
              unsavedImages.delete(image.name);
              return destroy(id).catch(() => undefined);
            });
        } finally {
          if (!uploading) await destroy(id).catch(() => undefined);
        }
      },
      async create({ source, resources, labels, allowOut }) {
        const policy = network(allowOut);
        if (source.kind === "template" && binding.images) return start(binding.images.sandboxesFrom(source.name), { labels, network: policy }, resources);
        const image = source.kind === "template" ? await findImage(source.name) : null;
        const from = source.kind === "snapshot" ? source.id : image?.snapshotId;
        if (from === undefined) throw failure("not_found", "the sandbox image of this size is gone.");
        const forked = await forkWhileSaving(from, labels);
        if (forked) return forked;
        try {
          return await start(sandboxes, {
            from, labels, ...(hostRules === "open" ? {} : { network: policy }), ...(binding.sizeOnRestore ? { size: size(resources) } : {}),
          }, resources);
        } catch (error) {
          if (image && isNotFound(error)) await options.images.forget(image.name);
          throw error;
        }
      },
      run: (id, input) => command(sandboxes, id, input),
      async start(id, line) {
        await capture(sandboxes, id, asSandboxUser(`setsid -f bash -c ${shellQuote(line)} </dev/null >/dev/null 2>&1`));
      },
      async writeFile(id, path, content) {
        const target = shellQuote(path);
        const [text, read] = typeof content === "string" ? [content, "cat"] : [Buffer.from(content).toString("base64"), "base64 -d"];
        const [first = "", ...rest] = text.match(WRITE_CHUNK) ?? [];
        await capture(sandboxes, id, asSandboxUser(`mkdir -p "$(dirname ${target})" && ${read} >${target}`), QUICK_COMMAND_MS, first);
        for (const chunk of rest) await capture(sandboxes, id, asSandboxUser(`${read} >>${target}`), QUICK_COMMAND_MS, chunk);
      },
      snapshot: (id) => snapshot(sandboxes, id),
      deleteSnapshot,
      async pause(id) {
        if ((await state(id)) !== "running") return;
        await guard(() => (binding.pause ?? sandboxes.pause!.bind(sandboxes))(id), id);
      },
      async resume(id) {
        if ((await state(id)) === "running") return;
        await guard(async () => {
          await (binding.resume ?? sandboxes.resume!.bind(sandboxes))(id);
          await binding.extendLife?.(id);
        }, id);
      },
      keepRunning,
      destroy,
      state,
      preview: (id, port) => guard(async (): Promise<SandboxPreview> => {
        const { url, headers, expiresAt } = await sandboxes.previewUrl(id, port);
        return { url, headers: { ...binding.previewHeaders, ...headers }, ...(expiresAt === undefined ? {} : { expiresAt }) };
      }, id),
      list: () => guard(async () =>
        binding.list
          ? binding.list()
          : (await sandboxes.list({})).map((sandbox) => ({ ref: sandbox.id, metadata: sandbox.labels, state: stateOf(sandbox.state) }))),
    };
  };
}
