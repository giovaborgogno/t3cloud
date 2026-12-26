import { createHash } from "node:crypto";
import { MAX_UPLOAD_BYTES } from "../body.ts";
import type { Config } from "../config.ts";

export function environmentId(config: Config) {
  return `t3cloud-${createHash("sha256").update(config.publicUrl).digest("hex").slice(0, 16)}`;
}

export function descriptor(config: Config, name = "") {
  return {
    environmentId: environmentId(config),
    label: name || "t3cloud",
    platform: { os: "linux", arch: "x64", machine: "cloud" },
    serverVersion: config.t3Version.split("-")[0]!,
    orchestrationProtocolVersion: 2,
    capabilities: {
      repositoryIdentity: true,
      projectMcpServerEdits: true,
      projectCloneTracking: true,
      pullRequests: true,
      pullRequestChecks: true,
      issues: true,
      mcpModeLimitHeader: true,
      linkFence: true,
      runScopedThreadWait: true,
      threadImport: true,
      oneTimeSchedules: true,
      scheduledTaskThreadModes: true,
      scheduledTaskSendMode: true,
      attachmentUploads: true,
      questionAttachments: true,
      fileAttachments: { maxUploadBytes: MAX_UPLOAD_BYTES },
    },
  };
}
