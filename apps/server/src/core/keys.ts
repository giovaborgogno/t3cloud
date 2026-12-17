import { eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { organizationKey } from "../db/schema.ts";
import type { OrganizationCipher, Vault } from "../vault/vault.ts";

export class Keys {
  private readonly ciphers = new Map<string, OrganizationCipher>();

  constructor(
    private readonly db: Database,
    private readonly vault: Vault,
  ) {}

  async create(organizationId: string) {
    const { key, wrapped } = this.vault.newOrganizationKey(organizationId);
    await this.db.insert(organizationKey).values({ organizationId, wrappedKey: wrapped }).onConflictDoNothing();
    const cipher = this.vault.cipher(key, organizationId);
    this.ciphers.set(organizationId, cipher);
    return cipher;
  }

  async cipher(organizationId: string) {
    const cached = this.ciphers.get(organizationId);
    if (cached) return cached;
    const [row] = await this.db
      .select()
      .from(organizationKey)
      .where(eq(organizationKey.organizationId, organizationId));
    if (!row) return this.create(organizationId);
    const cipher = this.vault.cipher(this.vault.unwrap(row.wrappedKey, organizationId), organizationId);
    this.ciphers.set(organizationId, cipher);
    return cipher;
  }
}
