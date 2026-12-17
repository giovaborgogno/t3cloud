export interface SandboxSecret {
  readonly env: string;
  readonly host: string;
  readonly header: string;
  readonly prefix: string;
  readonly id: string;
  readonly placeholder: string;
}

export interface SandboxSpec {
  readonly id: string;
  readonly workspace: string;
  readonly repo?: string;
  readonly setup?: string;
  readonly env?: Record<string, string>;
  readonly secrets?: readonly SandboxSecret[];
  readonly allow?: readonly string[];
  readonly image?: { readonly id: string; readonly workspace: string };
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
  storeSecret?(name: string, value: string): Promise<{ id: string; placeholder: string }>;
  forgetSecret?(id: string): Promise<void>;
  forgetImage?(id: string): Promise<void>;
}
