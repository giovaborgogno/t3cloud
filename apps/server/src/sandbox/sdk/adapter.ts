import type { SandboxSize, SandboxSystem } from "@t3cloud/contract";

export type SandboxResources = SandboxSize;

export type SandboxState = "running" | "paused" | "gone";

export interface SandboxImage {
  readonly name: string;
  readonly from: string;
  readonly system: SandboxSystem;
  readonly steps: readonly { readonly command: string; readonly root: boolean }[];
  readonly resources: SandboxResources;
}

export type SandboxSource =
  | { readonly kind: "template"; readonly name: string }
  | { readonly kind: "snapshot"; readonly id: string };

export interface CreateSandboxInput {
  readonly source: SandboxSource;
  readonly resources: SandboxResources;
  readonly labels: Record<string, string>;
  readonly allowOut: readonly string[] | null;
}

export interface CommandInput {
  readonly command: string;
  readonly root: boolean;
  readonly timeoutMs: number;
  readonly stdin?: string;
  readonly onOutput: (stream: "stdout" | "stderr", chunk: string) => void;
}

export interface SandboxPreview {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly expiresAt?: number;
}

export interface ListedSandbox {
  readonly ref: string;
  readonly metadata: Record<string, string>;
  readonly state: SandboxState;
}

export interface PlannedBuilder {
  readonly labels: Record<string, string>;
  readonly made: (ref: string) => Promise<unknown>;
}

export type PlanBuilder = () => Promise<PlannedBuilder>;

export interface SandboxAdapter {
  readonly inputChars?: number;
  limits(): Promise<SandboxResources>;
  hasImage(name: string): Promise<boolean>;
  buildImage(image: SandboxImage, onLog: (line: string) => void, planBuilder: PlanBuilder): Promise<void>;
  create(input: CreateSandboxInput): Promise<string>;
  run(id: string, input: CommandInput): Promise<number>;
  start(id: string, command: string): Promise<void>;
  writeFile(id: string, path: string, content: string | Uint8Array<ArrayBuffer>): Promise<void>;
  snapshot(id: string): Promise<string>;
  deleteSnapshot(snapshotId: string): Promise<void>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  keepRunning(id: string): Promise<void>;
  destroy(id: string): Promise<void>;
  state(id: string): Promise<SandboxState>;
  preview(id: string, port: number): Promise<SandboxPreview>;
  list(): Promise<ListedSandbox[]>;
}

export interface StoredImage {
  readonly name: string;
  readonly snapshotId: string;
}

export interface ImageStore {
  list(): Promise<readonly StoredImage[]>;
  save(image: StoredImage): Promise<void>;
  forget(name: string): Promise<void>;
}

export type Credentials = Readonly<Record<string, string>>;

export interface AdapterOptions {
  readonly credentials: Credentials;
  readonly pauseAfterMs: number;
  readonly images: ImageStore;
}
