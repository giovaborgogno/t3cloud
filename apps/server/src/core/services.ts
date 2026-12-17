import type { Config } from "../config.ts";
import type { Database } from "../db/client.ts";
import type { SandboxProvider } from "../sandbox/provider.ts";
import type { Vault } from "../vault/vault.ts";
import type { Keys } from "./keys.ts";

export interface Actor {
  readonly userId: string;
  readonly organizationId: string;
  readonly role: string;
  readonly via: "session" | "api-key" | "bearer" | "t3";
}

export interface Services {
  readonly config: Config;
  readonly db: Database;
  readonly vault: Vault;
  readonly keys: Keys;
  readonly provider: SandboxProvider;
}
