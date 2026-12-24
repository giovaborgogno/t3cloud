export const PROTOCOL_VERSION = "2025-06-18";

export const threadAddress = (environmentId: string, threadId = "") => `t3-thread://v2/${environmentId}/${threadId}`;
