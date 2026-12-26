import * as Schema from "effect/Schema";

export const ErrorCodes = {
  unauthenticated: { status: 401, exit: 3, retryable: false },
  forbidden: { status: 403, exit: 3, retryable: false },
  not_found: { status: 404, exit: 4, retryable: false },
  invalid_input: { status: 400, exit: 2, retryable: false },
  conflict: { status: 409, exit: 5, retryable: false },
  precondition_failed: { status: 412, exit: 6, retryable: false },
  sandbox_account_missing: { status: 412, exit: 6, retryable: false },
  limit_reached: { status: 412, exit: 6, retryable: false },
  provider_error: { status: 502, exit: 7, retryable: true },
  internal: { status: 500, exit: 1, retryable: true },
} as const;

export type ErrorCode = keyof typeof ErrorCodes;

export const ErrorBody = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    retryable: Schema.Boolean,
  }),
});

export class T3CloudError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }

  get status() {
    return ErrorCodes[this.code].status;
  }

  get retryable() {
    return ErrorCodes[this.code].retryable;
  }

  toBody() {
    return { error: { code: this.code, message: this.message, retryable: this.retryable } };
  }
}

export function isErrorCode(code: string): code is ErrorCode {
  return code in ErrorCodes;
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
