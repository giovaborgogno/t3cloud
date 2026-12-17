import { createHash } from "node:crypto";
import type { Config } from "../config.ts";

export function environmentId(config: Config) {
  return `berth-${createHash("sha256").update(config.publicUrl).digest("hex").slice(0, 16)}`;
}

export function descriptor(config: Config) {
  return {
    environmentId: environmentId(config),
    label: "berth",
    platform: { os: "linux", arch: "x64" },
    serverVersion: config.t3Version,
    orchestrationProtocolVersion: 2,
    capabilities: { repositoryIdentity: false },
  };
}
