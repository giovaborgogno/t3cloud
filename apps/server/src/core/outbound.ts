import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 15_000;

const reserved = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) reserved.addSubnet(address, prefix, "ipv4");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const embeddedV4 = new BlockList();
embeddedV4.addSubnet("2002::", 16, "ipv6");
embeddedV4.addSubnet("2001::", 32, "ipv6");

export function isPublicAddress(address: string) {
  if (isIP(address) === 4) return !reserved.check(address, "ipv4");
  return isIP(address) === 6 && publicV6.check(address, "ipv6") && !embeddedV4.check(address, "ipv6");
}

const bareHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, "");

const isLoopback = (host: string) =>
  host === "localhost" || host.endsWith(".localhost") || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));

export function secureUrl(text: string) {
  const url = URL.parse(text);
  if (!url || url.username || url.password) return null;
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(bareHost(url))) ? url : null;
}

export class Unreachable extends Error {}

export interface OutboundResponse {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly text: string | null;
}

export class Outbound {
  constructor(private readonly allowPrivate: boolean) {}

  reaches(url: URL) {
    if (this.allowPrivate) return true;
    const host = bareHost(url);
    return url.protocol === "https:" && !isLoopback(host) && (!isIP(host) || isPublicAddress(host));
  }

  private readonly lookup: LookupFunction = (host, options, done) => {
    lookup(host, { ...options, all: true }).then((found) => {
      const usable = this.allowPrivate ? found : found.filter(({ address }) => isPublicAddress(address));
      if (!usable.length) return done(new Unreachable("no public address"), "", 4);
      if (options.all) return (done as unknown as (error: null, addresses: typeof usable) => void)(null, usable);
      done(null, usable[0]!.address, usable[0]!.family);
    }, (error) => done(error, "", 4));
  };

  request(target: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<OutboundResponse> {
    const url = secureUrl(target);
    if (!url || !this.reaches(url)) return Promise.reject(new Unreachable("address not allowed"));
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const request = (url.protocol === "https:" ? https : http).request(url, {
        method: init.method ?? "GET",
        headers: { accept: "application/json", "user-agent": "t3cloud", ...init.headers },
        lookup: this.lookup,
        agent: false,
      }, (response) => {
        const finish = (text: string | null) => {
          clearTimeout(timer);
          resolve({ status: response.statusCode ?? 0, headers: response.headers, text });
        };
        if (response.headers["content-type"]?.startsWith("text/event-stream")) {
          finish(null);
          return void request.destroy();
        }
        response.on("data", (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size <= MAX_BYTES) return void chunks.push(chunk);
          finish(null);
          request.destroy();
        });
        response.on("end", () => finish(Buffer.concat(chunks).toString()));
        response.on("error", fail);
      });
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(new Unreachable(error.message));
      };
      const timer = setTimeout(() => request.destroy(new Error("timed out")), TIMEOUT_MS);
      request.on("error", fail);
      request.end(init.body);
    });
  }
}
