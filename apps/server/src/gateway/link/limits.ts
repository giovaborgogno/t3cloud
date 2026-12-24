import * as Schema from "effect/Schema";
import { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { isRuntimeModeAbove, ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { LinkAccess } from "@t3cloud/db/schema";
import { LinkFailure } from "./failure.ts";

export interface Limits {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

export const LINK_ACCESS: readonly LinkAccess[] = AuthMcpClientAccess.literals;

const isRuntimeMode = Schema.is(RuntimeMode);
const isInteractionMode = Schema.is(ProviderInteractionMode);

export function limitsOf(access: LinkAccess, header: string | null): Limits | null {
  const held: Limits = { runtimeMode: access === "read-only" ? "approval-required" : access, interactionMode: "default" };
  if (header === null) return held;
  const [runtimeMode, interactionMode, ...rest] = header.trim().split("/");
  if (rest.length || !isRuntimeMode(runtimeMode) || !isInteractionMode(interactionMode)) return null;
  return { runtimeMode: isRuntimeModeAbove(runtimeMode, held.runtimeMode) ? held.runtimeMode : runtimeMode, interactionMode };
}

export const limitsHeader = ({ runtimeMode, interactionMode }: Limits) => `${runtimeMode}/${interactionMode}`;

export function modesWithin(limits: Limits, asked: { runtimeMode?: unknown; interactionMode?: unknown }): Limits {
  const runtimeMode = asked.runtimeMode ?? limits.runtimeMode;
  const interactionMode = asked.interactionMode ?? limits.interactionMode;
  if (!isRuntimeMode(runtimeMode) || !isInteractionMode(interactionMode))
    throw new LinkFailure("invalid_request", "That runtime or interaction mode does not exist.");
  if (isRuntimeModeAbove(runtimeMode, limits.runtimeMode))
    throw new LinkFailure("runtime_mode_escalation_denied", `${runtimeMode} is broader than ${limits.runtimeMode}, which this link and its caller allow.`);
  if (limits.interactionMode === "plan" && interactionMode !== "plan")
    throw new LinkFailure("interaction_mode_escalation_denied", `${interactionMode} is broader than ${limits.interactionMode}, which the caller allows.`);
  return { runtimeMode, interactionMode };
}
