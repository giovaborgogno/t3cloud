import type { SandboxEndpoint } from "./provider.ts";

export function endpointUrl({ url }: Pick<SandboxEndpoint, "url">, path: string) {
  const base = new URL(url);
  const split = path.indexOf("?");
  const pathname = split < 0 ? path : path.slice(0, split);
  const query = [split < 0 ? "" : path.slice(split + 1), base.search.slice(1)].filter(Boolean).join("&");
  return `${base.origin}${base.pathname.replace(/\/+$/, "")}${pathname}${query ? `?${query}` : ""}`;
}

export const socketUrl = (endpoint: Pick<SandboxEndpoint, "url">, path: string) => endpointUrl(endpoint, path).replace(/^http/, "ws");
