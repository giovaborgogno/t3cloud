export type SandboxErrorCode =
  | "auth"
  | "invalid_argument"
  | "not_found"
  | "quota"
  | "timeout"
  | "aborted"
  | "unavailable"
  | "outcome_unknown"
  | "provider";

export interface SandboxErrorOptions {
  readonly code: SandboxErrorCode;
  readonly provider: string;
  readonly sandboxId?: string;
  readonly status?: number;
}

export class SandboxError extends Error {
  readonly code: SandboxErrorCode;
  readonly provider: string;
  readonly sandboxId: string | undefined;
  readonly status: number | undefined;

  constructor(message: string, options: SandboxErrorOptions) {
    super(message);
    this.name = "SandboxError";
    this.code = options.code;
    this.provider = options.provider;
    this.sandboxId = options.sandboxId;
    this.status = options.status;
  }
}

export const isNotFound = (error: unknown) => error instanceof SandboxError && error.code === "not_found";

export function codeForStatus(status: number): SandboxErrorCode {
  if (status === 400 || status === 422) return "invalid_argument";
  if (status === 401 || status === 403) return "auth";
  if (status === 404 || status === 410) return "not_found";
  if (status === 402 || status === 429 || status === 507) return "quota";
  if (status === 408 || status === 504) return "timeout";
  if (status === 502 || status === 503) return "unavailable";
  return "provider";
}
