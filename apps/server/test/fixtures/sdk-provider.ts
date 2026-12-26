import type { SdkBinding } from "../../src/sandbox/sdk/bridge.ts";

type Provider = SdkBinding["sandboxes"];
type CreateInput = Parameters<Provider["create"]>[0];

const missing = () => Object.assign(new Error("no such sandbox"), { code: "not_found" });

export function fakeSdkProvider() {
  let next = 0;
  const state = {
    sandboxes: new Map<string, { labels: Record<string, string>; state: "running" | "paused" }>(),
    snapshots: new Set<string>(),
    created: [] as CreateInput[],
    calls: [] as string[],
    fail: null as Error | null,
    exec: (_command: string, _stdin?: string): { exitCode: number | null; timedOut?: boolean; output?: string; stdout?: string } => ({ exitCode: 0 }),
  };
  const find = (id: string) => {
    if (state.fail) throw state.fail;
    const sandbox = state.sandboxes.get(id);
    if (!sandbox) throw missing();
    return sandbox;
  };
  const info = (id: string) => ({ id, ...find(id) });
  const provider = {
    async create(input: CreateInput) {
      if (input.from !== undefined && !state.snapshots.has(input.from as string)) throw missing();
      state.created.push(input);
      const id = `box-${++next}`;
      state.sandboxes.set(id, { labels: { ...input.labels }, state: "running" });
      return info(id);
    },
    connect: async (id: string) => info(id),
    async list() {
      if (state.fail) throw state.fail;
      return [...state.sandboxes.keys()].map(info);
    },
    async destroy(id: string) {
      find(id);
      state.sandboxes.delete(id);
    },
    async exec(id: string, { command, stdin, onChunk }: Parameters<Provider["exec"]>[1]) {
      find(id);
      const { exitCode, timedOut = false, output = "", stdout = "" } = state.exec(command, stdin as string | undefined);
      if (output) onChunk?.({ stream: "stderr", text: output } as never);
      if (stdout) onChunk?.({ stream: "stdout", text: stdout } as never);
      return { exitCode, timedOut, stdout, stderr: output };
    },
    previewUrl: async (id: string, port: number) => ({ url: `https://${port}-${id}.example.com`, headers: {} }),
    async snapshot(id: string) {
      find(id);
      state.calls.push("snapshot");
      const snapshot = `snap-${++next}`;
      state.snapshots.add(snapshot);
      return { id: snapshot };
    },
    async deleteSnapshot(id: string) {
      if (!state.snapshots.delete(id)) throw missing();
    },
    async pause(id: string) {
      state.calls.push("pause");
      find(id).state = "paused";
    },
    async resume(id: string) {
      state.calls.push("resume");
      find(id).state = "running";
    },
  };
  return Object.assign(state, { provider: provider as unknown as Provider });
}
