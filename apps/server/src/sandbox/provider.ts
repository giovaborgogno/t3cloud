import { createHash } from "node:crypto";
import type { SandboxProviderId, SandboxSystem } from "@t3cloud/contract";
import type { Credentials, ListedSandbox, PlanBuilder, SandboxPreview, SandboxResources, SandboxSource, SandboxState } from "./sdk/adapter.ts";

export type { SandboxResources, SandboxState } from "./sdk/adapter.ts";

export const LOCAL_ACCOUNT = { provider: "local", credentials: {} } as const;

export interface SandboxAccount {
  readonly provider: SandboxProviderId | "local";
  readonly credentials: Credentials;
}

export const accountFingerprint = ({ provider, credentials }: SandboxAccount) =>
  `${provider}:${createHash("sha256").update(JSON.stringify(Object.entries(credentials).sort(([a], [b]) => (a < b ? -1 : 1)))).digest("hex")}`;

interface SandboxNetwork {
  readonly allowOut: readonly string[] | null;
}

export interface CreateSandbox {
  readonly source: SandboxSource;
  readonly resources: SandboxResources;
  readonly metadata: Record<string, string>;
  readonly network: SandboxNetwork;
}

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ExecOptions {
  readonly timeoutMs?: number;
  readonly root?: boolean;
  readonly stdin?: string;
  readonly onOutput?: (chunk: string) => void;
}

export type SandboxEndpoint = SandboxPreview;

export interface SandboxProvider {
  root(account: SandboxAccount, ref: string): string;
  limits(account: SandboxAccount): Promise<SandboxResources>;
  prepare(
    account: SandboxAccount,
    template: string,
    t3Version: string,
    resources: SandboxResources,
    system: SandboxSystem,
    log: (line: string) => void,
    planBuilder: PlanBuilder,
  ): Promise<string>;
  create(account: SandboxAccount, spec: CreateSandbox): Promise<string>;
  exec(account: SandboxAccount, ref: string, command: string, options?: ExecOptions): Promise<ExecResult>;
  inputChars(account: SandboxAccount): number;
  spawn(account: SandboxAccount, ref: string, command: string): Promise<void>;
  writeFile(account: SandboxAccount, ref: string, path: string, content: string | Uint8Array<ArrayBuffer>): Promise<void>;
  snapshot(account: SandboxAccount, ref: string): Promise<string>;
  deleteSnapshot(account: SandboxAccount, id: string): Promise<void>;
  pause(account: SandboxAccount, ref: string): Promise<void>;
  resume(account: SandboxAccount, ref: string): Promise<void>;
  kill(account: SandboxAccount, ref: string): Promise<void>;
  state(account: SandboxAccount, ref: string): Promise<SandboxState>;
  keepAlive(account: SandboxAccount, ref: string): Promise<void>;
  endpoint(account: SandboxAccount, ref: string, port: number): Promise<SandboxEndpoint>;
  list(account: SandboxAccount): Promise<ListedSandbox[]>;
}

export class SandboxCommandFailed extends Error {
  constructor(
    readonly command: string,
    readonly result: ExecResult,
  ) {
    super(`command failed with exit code ${result.exitCode}: ${(result.stderr || result.stdout).trim().slice(-2000)}`);
  }
}
