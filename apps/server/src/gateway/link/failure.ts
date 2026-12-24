type LinkFailureCode =
  | "capability_denied"
  | "provider_unavailable"
  | "model_unavailable"
  | "runtime_mode_escalation_denied"
  | "interaction_mode_escalation_denied"
  | "thread_not_found"
  | "invalid_request"
  | "orchestration_error";

export class LinkFailure extends Error {
  constructor(
    readonly code: LinkFailureCode,
    message: string,
  ) {
    super(message);
  }
}
