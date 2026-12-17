export interface SandboxSpec {
  readonly id: string;
  readonly workspace: string;
  readonly repo?: string | null;
  readonly setup?: string | null;
  readonly env: Record<string, string>;
  readonly rules: Record<string, Record<string, string>>;
  readonly allow?: readonly string[] | null;
  readonly image?: { readonly id: string; readonly workspace: string } | null;
  readonly capture?: boolean;
}

export interface SandboxEndpoint {
  readonly http: string;
  readonly ws: string;
}

export interface CreatedSandbox {
  readonly handle: string;
  readonly image?: string;
}

export interface SandboxDriver {
  readonly name: string;
  create(spec: SandboxSpec): Promise<CreatedSandbox>;
  start(handle: string): Promise<void>;
  stop(handle: string): Promise<void>;
  delete(handle: string): Promise<void>;
  endpoint(handle: string): Promise<SandboxEndpoint>;
  issueToken(handle: string): Promise<string>;
  isRunning(handle: string): Promise<boolean>;
  keepAlive?(handle: string): Promise<void>;
  forgetImage?(id: string): Promise<void>;
}
