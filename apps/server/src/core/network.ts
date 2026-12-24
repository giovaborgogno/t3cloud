import type { Network } from "@berth/db/schema";

export const PACKAGE_MANAGER_HOSTS = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "static.crates.io",
  "index.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "rubygems.org",
  "repo.maven.apache.org",
  "deb.debian.org",
  "security.debian.org",
  "archive.ubuntu.com",
  "bun.sh",
];

export const PROVIDER_HOSTS: Record<string, readonly string[]> = {
  claudeAgent: ["api.anthropic.com", "mcp-proxy.anthropic.com", "claude.ai", "statsig.anthropic.com", "console.anthropic.com"],
  codex: ["api.openai.com", "chatgpt.com", "auth.openai.com"],
  opencode: ["opencode.ai", "api.anthropic.com", "api.openai.com", "openrouter.ai"],
};

export function gitHosts(urls: readonly string[]) {
  const hosts = new Set<string>();
  for (const url of urls) {
    const host = /^https:\/\/([^/]+)\//.exec(url)?.[1] ?? "github.com";
    hosts.add(host);
    if (host === "github.com") {
      hosts.add("api.github.com");
      hosts.add("codeload.github.com");
      hosts.add("objects.githubusercontent.com");
    }
  }
  return [...hosts];
}

export function allowOut(network: Network, providers: readonly string[], repositoryUrls: readonly string[]) {
  if (network.mode === "full") return null;
  return [
    ...new Set([
      ...network.hosts,
      ...(network.packageManagers ? PACKAGE_MANAGER_HOSTS : []),
      ...providers.flatMap((provider) => PROVIDER_HOSTS[provider] ?? []),
      ...gitHosts(repositoryUrls),
    ]),
  ];
}
