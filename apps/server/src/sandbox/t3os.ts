import type { McpServer } from "../core/mcp-servers.ts";

const SCREEN_SERVER = "/usr/local/lib/t3os/desktop_mcp.py";

export const HAS_SCREENS = `[ -x /usr/local/bin/t3os-space ] && [ -f ${SCREEN_SERVER} ]`;

export const SCREEN_TOOLS: McpServer = {
  name: "desktop",
  enabled: true,
  eager: false,
  transport: { type: "stdio", command: "/usr/bin/python3", args: [SCREEN_SERVER], env: [] },
};
