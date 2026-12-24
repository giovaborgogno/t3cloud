import type { CreateInput, Provider } from "@opencoredev/sandbox-sdk/provider";
import { shellQuote } from "../shell-quote.ts";
import type {
  AdapterOptions, CommandInput, Credentials, SandboxAdapter, SandboxImage, SandboxPreview, SandboxResources, SandboxState,
} from "./adapter.ts";
import { codeOfVendorError, isNotFound, SandboxError, type SandboxErrorCode } from "./errors.ts";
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

export interface SdkBinding {
  readonly sandboxes: SdkProvider;
  readonly base?: (resources: SandboxResources) => SdkProvider;
  readonly limits: () => Promise<SandboxResources>;
  readonly size?: (resources: SandboxResources) => CreateInput["size"];
  readonly sizeOnRestore?: boolean;
  readonly hosts?: "wildcards" | "names";
  readonly lifetime?: Pick<CreateInput, "idleTimeoutMs" | "timeoutMs">;
  readonly longestCommandMs?: number;
  readonly images?: NativeImages;
  readonly afterCreate?: (id: string, resources: SandboxResources) => Promise<void>;
  readonly state?: (id: string) => Promise<SandboxState>;
  readonly pause?: (id: string) => Promise<void>;
  readonly resume?: (id: string) => Promise<void>;
  readonly keepRunning?: (id: string) => Promise<unknown>;
  readonly extendLife?: (id: string) => Promise<unknown>;
  readonly deleteSnapshot?: (snapshotId: string) => Promise<unknown>;
  readonly previewHeaders?: Readonly<Record<string, string>>;
  readonly list?: () => ReturnType<SandboxAdapter["list"]>;
}

export interface SdkDefinition {
  readonly label: string;
  readonly open: (credentials: Credentials, pauseAfterMs: number) => SdkBinding;
}

export const T3_PORT = 3773;

const QUICK_COMMAND_MS = 60_000;
const NPM_CACHE = "/var/tmp/.t3cloud-npm";
const IMAGE_STEP_MS = 30 * 60_000;
const ACTIVITY_MS = 120_000;
const WRITE_CHUNK = /[^]{1,60000}/gu;
const DETACHED_POLL_MS = 1_500;
const DETACHED_READ_BYTES = 512 * 1024;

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

export const stateOf = (state: "running" | "paused" | "stopped"): SandboxState => (state === "running" ? "running" : "paused");

export const exactSize = ({ cpus, memoryGb, diskGb }: SandboxResources) => ({ cpu: cpus, memoryMb: memoryGb * 1024, diskGb });

export const sizeWithoutDisk = ({ cpus, memoryGb }: SandboxResources) => ({ cpu: cpus, memoryMb: memoryGb * 1024 });

const sizeSuffix = (name: string) => /-r\d+(-\d+cpu-\d+gb-\d+gbdisk)$/.exec(name)?.[1] ?? null;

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

export function bridge(definition: SdkDefinition) {
  return (options: AdapterOptions): SandboxAdapter => {
    const { label } = definition;
    const secrets = Object.values(options.credentials).filter((value) => value.length >= 8);
    const binding = definition.open(options.credentials, options.pauseAfterMs);
    const { sandboxes, base = () => sandboxes, size = exactSize } = binding;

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

    const state = (id: string) => guard(async (): Promise<SandboxState> => {
      try {
        return binding.state ? await binding.state(id) : stateOf((await sandboxes.connect(id)).state);
      } catch (error) {
        if (isNotFound(translate(error))) return "gone";
        throw error;
      }
    }, id);

    const network = (allowOut: readonly string[] | null): CreateInput["network"] => {
      if (allowOut === null) return "all";
      if (!binding.hosts) throw failure("invalid_argument", "this provider cannot limit which hosts a sandbox reaches. Give the environment full internet access, or use another provider.");
      const wildcard = binding.hosts === "names" ? allowOut.find((host) => host.includes("*")) : undefined;
      if (wildcard) throw failure("invalid_argument", `this provider only allows exact host names, not ${wildcard}.`);
      return { allow: [...allowOut] };
    };

    const execute = async (provider: SdkProvider, id: string, command: string, input: Omit<CommandInput, "command" | "root"> & { stdin?: string }) => {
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

    const whileActive = async <T>(id: string, work: () => Promise<T>) => {
      const timer = setInterval(() => void keepRunning(id).catch(() => undefined), ACTIVITY_MS);
      try {
        return await work();
      } finally {
        clearInterval(timer);
      }
    };

    const wrap = ({ command, root, timeoutMs }: Pick<CommandInput, "command" | "root" | "timeoutMs">) =>
      (root ? asRoot : asSandboxUser)(command, timeoutMs);

    const detached = async (provider: SdkProvider, id: string, input: CommandInput) => {
      const dir = `/tmp/.t3cloud-${crypto.randomUUID()}`;
      const job = `echo $$ >${dir}/pid; bash ${dir}/run >${dir}/stdout 2>${dir}/stderr </dev/null; echo $? >${dir}/exit.next; mv ${dir}/exit.next ${dir}/exit`;
      const as = (command: string) => wrap({ command, root: input.root, timeoutMs: QUICK_COMMAND_MS });
      await capture(provider, id, as(`mkdir -m 700 ${dir} && cat >${dir}/run && setsid -f bash -c ${shellQuote(job)} </dev/null >/dev/null 2>&1`), QUICK_COMMAND_MS, input.command);
      const read = { stdout: 0, stderr: 0 };
      const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
      const drain = async (stream: "stdout" | "stderr") => {
        const encoded = await capture(provider, id, as(`tail -c +${read[stream] + 1} ${dir}/${stream} 2>/dev/null | head -c ${DETACHED_READ_BYTES} | base64 | tr -d '\\n'`));
        const bytes = Buffer.from(encoded, "base64");
        read[stream] += bytes.length;
        if (bytes.length) input.onOutput(stream, decoders[stream].decode(bytes, { stream: true }));
        return bytes.length;
      };
      const deadline = Date.now() + input.timeoutMs;
      try {
        for (;;) {
          const exit = (await capture(provider, id, as(`cat ${dir}/exit 2>/dev/null || true`))).trim();
          const moved = (await drain("stdout")) + (await drain("stderr"));
          if (exit && !moved) return Number(exit);
          if (Date.now() > deadline) {
            await capture(provider, id, as(`kill -KILL -- -"$(cat ${dir}/pid)" 2>/dev/null || true`));
            throw failure("timeout", `the command did not finish within ${Math.round(input.timeoutMs / 1000)} seconds.`, id);
          }
          if (!moved) await Bun.sleep(DETACHED_POLL_MS);
        }
      } finally {
        await capture(provider, id, as(`rm -rf ${dir}`)).catch(() => undefined);
      }
    };

    const command = (provider: SdkProvider, id: string, input: CommandInput) =>
      whileActive(id, () =>
        binding.longestCommandMs !== undefined && input.timeoutMs > binding.longestCommandMs
          ? detached(provider, id, input)
          : execute(provider, id, wrap(input), input));

    const snapshot = async (provider: SdkProvider, id: string) => {
      await capture(provider, id, "sync");
      const { id: snapshotId } = await guard(() => provider.snapshot!(id), id);
      return snapshotId;
    };

    const deleteSnapshot = (snapshotId: string) => guard(async () => {
      try {
        if (binding.deleteSnapshot) await binding.deleteSnapshot(snapshotId);
        else await sandboxes.deleteSnapshot!(snapshotId);
      } catch (error) {
        if (!isNotFound(translate(error))) throw error;
      }
    });

    const destroy = (id: string) => guard(async () => {
      try {
        await sandboxes.destroy(id);
      } catch (error) {
        if (!isNotFound(translate(error))) throw error;
      }
    }, id);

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

    const findImage = async (name: string) => (await options.images.list()).find((image) => image.name === name) ?? null;

    const dropReplacedImages = async (name: string) => {
      const size = sizeSuffix(name);
      for (const image of await options.images.list()) {
        if (image.name === name || !size || sizeSuffix(image.name) !== size) continue;
        await deleteSnapshot(image.snapshotId).catch(() => undefined);
        await options.images.forget(image.name);
      }
    };

    return {
      limits: () => guard(binding.limits),
      hasImage: async (name) => (binding.images ? guard(() => binding.images!.has(name)) : (await findImage(name)) !== null),
      async buildImage(image, onLog) {
        if (binding.images) return guard(() => binding.images!.build(image, onLog));
        const bases = base(image.resources);
        const id = await start(bases, { labels: { t3cloud: "image" }, network: "all", size: size(image.resources) }, image.resources);
        try {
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
          await options.images.save({ name: image.name, snapshotId: await snapshot(bases, id) });
        } finally {
          await destroy(id).catch(() => undefined);
        }
        await dropReplacedImages(image.name).catch(() => undefined);
      },
      async create({ source, resources, labels, allowOut }) {
        const policy = network(allowOut);
        if (source.kind === "template" && binding.images) return start(binding.images.sandboxesFrom(source.name), { labels, network: policy }, resources);
        const image = source.kind === "template" ? await findImage(source.name) : null;
        const from = source.kind === "snapshot" ? source.id : image?.snapshotId;
        if (from === undefined) throw failure("not_found", "the sandbox image of this size is gone.");
        try {
          return await start(sandboxes, {
            from, labels, ...(binding.hosts ? { network: policy } : {}), ...(binding.sizeOnRestore ? { size: size(resources) } : {}),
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
        const [first = "", ...rest] = content.match(WRITE_CHUNK) ?? [];
        await capture(sandboxes, id, asSandboxUser(`mkdir -p "$(dirname ${target})" && cat >${target}`), QUICK_COMMAND_MS, first);
        for (const chunk of rest) await capture(sandboxes, id, asSandboxUser(`cat >>${target}`), QUICK_COMMAND_MS, chunk);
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
