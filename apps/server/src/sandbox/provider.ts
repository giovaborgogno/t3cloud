export interface SandboxAccount {
  readonly provider: "e2b" | "local";
  readonly apiKey: string;
}

export type SandboxSource =
  | { readonly kind: "template"; readonly name: string }
  | { readonly kind: "snapshot"; readonly id: string };

export interface SandboxNetwork {
  readonly allowOut: readonly string[] | null;
}

export interface CreateSandbox {
  readonly source: SandboxSource;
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
  readonly onOutput?: (chunk: string) => void;
}

export interface SandboxEndpoint {
  readonly http: string;
  readonly ws: string;
  readonly headers: Record<string, string>;
}

export type SandboxState = "running" | "paused" | "gone";

export interface ListedSandbox {
  readonly ref: string;
  readonly metadata: Record<string, string>;
  readonly state: SandboxState;
}

export interface SandboxProvider {
  readonly root: (ref: string) => string;
  limits(account: SandboxAccount): Promise<SandboxResources>;
  prepare(
    account: SandboxAccount,
    template: string,
    t3Version: string,
    resources: SandboxResources,
    log: (line: string) => void,
  ): Promise<string>;
  create(account: SandboxAccount, spec: CreateSandbox): Promise<string>;
  exec(account: SandboxAccount, ref: string, command: string, options?: ExecOptions): Promise<ExecResult>;
  spawn(account: SandboxAccount, ref: string, command: string): Promise<void>;
  writeFile(account: SandboxAccount, ref: string, path: string, content: string): Promise<void>;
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

export interface SandboxResources {
  readonly cpus: number;
  readonly memoryGb: number;
  readonly diskGb: number;
}
