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

const REFUSED = new Set<SandboxErrorCode>(["auth", "invalid_argument", "not_found", "quota"]);

export const mayHaveMadeIt = (error: unknown) => !(error instanceof SandboxError && REFUSED.has(error.code));

export function ignoreMissing(error: unknown) {
  if (!isNotFound(error)) throw error;
}

export function codeForStatus(status: number): SandboxErrorCode {
  if (status === 400 || status === 422) return "invalid_argument";
  if (status === 401 || status === 403) return "auth";
  if (status === 404 || status === 410) return "not_found";
  if (status === 402 || status === 429 || status === 507) return "quota";
  if (status === 408 || status === 504) return "timeout";
  if (status === 502 || status === 503) return "unavailable";
  return "provider";
}

const GRPC_CODES: Record<number, SandboxErrorCode> = {
  3: "invalid_argument", 4: "timeout", 5: "not_found", 7: "auth", 8: "quota", 14: "unavailable", 16: "auth",
};

export function codeOfVendorError(error: unknown): SandboxErrorCode | null {
  if (typeof error !== "object" || error === null) return null;
  const { name, code, status, statusCode, response } = error as {
    name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown; response?: { status?: unknown };
  };
  for (const answered of [response?.status, statusCode, status])
    if (typeof answered === "number" && answered >= 400) return codeForStatus(answered);
  if (typeof code === "number" && GRPC_CODES[code]) return GRPC_CODES[code];
  if (typeof name !== "string") return null;
  if (/^(Session|Snapshot)?(NotFound|Expired|Terminated)Error$/.test(name)) return "not_found";
  if (/^(Missing|Invalid)AuthTokenError$|^(Unauthorized|PermissionDenied|Authentication)Error$/.test(name)) return "auth";
  return null;
}
