export interface SandboxSpec {
  readonly id: string;
  readonly workspace: string;
  readonly repo?: string;
  readonly setup?: string;
  readonly env?: Record<string, string>;
}

export interface SandboxEndpoint {
  readonly http: string;
  readonly ws: string;
}

export interface SandboxDriver {
  readonly name: string;
  create(spec: SandboxSpec): Promise<string>;
  start(handle: string): Promise<void>;
  stop(handle: string): Promise<void>;
  delete(handle: string): Promise<void>;
  endpoint(handle: string): Promise<SandboxEndpoint>;
  issueToken(handle: string): Promise<string>;
  isRunning(handle: string): Promise<boolean>;
  keepAlive?(handle: string): Promise<void>;
}
