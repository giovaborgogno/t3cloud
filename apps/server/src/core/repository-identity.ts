const PROVIDERS: Record<string, string> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
  "bitbucket.org": "bitbucket",
  "codeberg.org": "forgejo",
  "git.cafe": "gitcafe",
  "dev.azure.com": "azure-devops",
};

const keepsGitSuffix = (host: string) => /(^|\.)dev\.azure\.com$|\.visualstudio\.com$/.test(host);

export function repositoryProvider(url: string) {
  return PROVIDERS[URL.parse(url)?.host.toLowerCase() ?? ""] ?? null;
}

export function repositoryIdentity(url: string, rootPath: string) {
  const { host, pathname } = new URL(url);
  const path = pathname.split("/").filter(Boolean).join("/");
  const displayName = keepsGitSuffix(host) ? path : path.replace(/\.git$/i, "");
  const segments = displayName.split("/");
  const provider = repositoryProvider(url);
  return {
    canonicalKey: `${host}/${displayName}`.toLowerCase(),
    locator: { source: "git-remote", remoteName: "origin", remoteUrl: url },
    rootPath,
    displayName,
    ...(provider ? { provider } : {}),
    owner: segments[0]!,
    name: segments.at(-1)!,
  };
}

export const repositoryKey = (url: string) => repositoryIdentity(url, "/").canonicalKey;

const SSH_REMOTE = /^(?:ssh:\/\/)?(?:[^@/:\s]+@)?([A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z0-9-]+)(?::(?!\d+\/)|(?::\d+)?\/)\/?(\S+)$/;

export function httpsRemote(remote: string) {
  const trimmed = remote.trim();
  if (/^https:\/\//i.test(trimmed)) {
    const url = URL.parse(trimmed);
    return url ? `https://${url.host}${url.pathname}` : trimmed;
  }
  const ssh = /^https?:|^git:|^file:/i.test(trimmed) ? null : SSH_REMOTE.exec(trimmed);
  return ssh ? `https://${ssh[1]}/${ssh[2]}` : trimmed;
}
