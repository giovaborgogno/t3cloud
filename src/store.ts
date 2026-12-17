import { join } from "node:path";
import { and, asc, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import * as tables from "./db/schema.ts";
import type { SecretRule } from "./db/schema.ts";
import type { Vault } from "./vault.ts";

export type { SecretRule } from "./db/schema.ts";

export interface SecretRecord {
  id: string;
  scope: string;
  name: string;
  mode: "inside" | "outbound";
  rules: SecretRule[];
  placeholder: string | null;
}

export type EnvironmentRecord = Omit<typeof tables.environments.$inferSelect, "createdAt">;

export interface SandboxRecord {
  id: string;
  environmentId: string;
  name: string;
  handle: string;
  workspace: string;
  session: boolean;
  token: string;
  settingsApplied: number;
  projects: unknown[];
  threads: unknown[];
}

const GLOBAL = "global";

const publicSecret = (row: typeof tables.secrets.$inferSelect): SecretRecord => ({
  id: row.id,
  scope: row.scope,
  name: row.name,
  mode: row.mode,
  rules: row.rules,
  placeholder: row.placeholder,
});

export class Store {
  static readonly GLOBAL = GLOBAL;
  private readonly db;

  constructor(
    url: string,
    private readonly vault: Vault,
  ) {
    this.db = drizzle(url);
  }

  async migrate() {
    await migrate(this.db, { migrationsFolder: join(import.meta.dir, "..", "drizzle") });
  }

  close() {
    return this.db.$client.close();
  }

  async meta(key: string) {
    const [row] = await this.db.select().from(tables.meta).where(eq(tables.meta.key, key));
    return row ? this.vault.open(row.sealed, `meta:${key}`) : undefined;
  }

  async setMeta(key: string, value: string) {
    const sealed = this.vault.seal(value, `meta:${key}`);
    await this.db
      .insert(tables.meta)
      .values({ key, sealed })
      .onConflictDoUpdate({ target: tables.meta.key, set: { sealed } });
  }

  async environments(): Promise<EnvironmentRecord[]> {
    const rows = await this.db
      .select()
      .from(tables.environments)
      .orderBy(asc(tables.environments.createdAt));
    return rows.map(({ createdAt: _created, ...environment }) => environment);
  }

  async saveEnvironment(environment: EnvironmentRecord) {
    const { id: _id, ...changes } = environment;
    await this.db
      .insert(tables.environments)
      .values(environment)
      .onConflictDoUpdate({ target: tables.environments.id, set: changes });
  }

  async deleteEnvironment(id: string) {
    await this.db.transaction(async (tx) => {
      await tx.delete(tables.secrets).where(eq(tables.secrets.scope, id));
      await tx.delete(tables.environments).where(eq(tables.environments.id, id));
    });
  }

  async secrets(scope?: string): Promise<SecretRecord[]> {
    const rows = await this.db
      .select()
      .from(tables.secrets)
      .where(scope ? eq(tables.secrets.scope, scope) : undefined)
      .orderBy(asc(tables.secrets.scope), asc(tables.secrets.name));
    return rows.map(publicSecret);
  }

  async secretValues(scopes: string[]) {
    const rows = await this.db
      .select()
      .from(tables.secrets)
      .where(inArray(tables.secrets.scope, scopes));
    const byName = new Map<string, SecretRecord & { value: string }>();
    for (const scope of scopes)
      for (const row of rows.filter((candidate) => candidate.scope === scope))
        byName.set(row.name, {
          ...publicSecret(row),
          value: this.vault.open(row.sealed, `secret:${row.id}`),
        });
    return [...byName.values()];
  }

  async setSecret(secret: Omit<SecretRecord, "id"> & { value?: string }) {
    const [existing] = await this.db
      .select()
      .from(tables.secrets)
      .where(and(eq(tables.secrets.scope, secret.scope), eq(tables.secrets.name, secret.name)));
    if (!existing && !secret.value) throw new Error(`secret ${secret.name} needs a value`);
    const id = existing?.id ?? crypto.randomUUID();
    const sealed = secret.value ? this.vault.seal(secret.value, `secret:${id}`) : existing!.sealed;
    const changes = {
      mode: secret.mode,
      rules: secret.rules,
      placeholder: secret.placeholder,
      sealed,
      updatedAt: new Date(),
    };
    await this.db
      .insert(tables.secrets)
      .values({ id, scope: secret.scope, name: secret.name, ...changes })
      .onConflictDoUpdate({ target: tables.secrets.id, set: changes });
    return id;
  }

  async deleteSecret(scope: string, name: string) {
    await this.db
      .delete(tables.secrets)
      .where(and(eq(tables.secrets.scope, scope), eq(tables.secrets.name, name)));
  }

  async sandboxes(): Promise<SandboxRecord[]> {
    const rows = await this.db.select().from(tables.sandboxes);
    return rows.map((row) => ({ ...row, token: this.vault.open(row.token, `sandbox:${row.id}`) }));
  }

  async saveSandbox(sandbox: SandboxRecord) {
    const row = { ...sandbox, token: this.vault.seal(sandbox.token, `sandbox:${sandbox.id}`) };
    const { id: _id, ...changes } = row;
    await this.db
      .insert(tables.sandboxes)
      .values(row)
      .onConflictDoUpdate({ target: tables.sandboxes.id, set: changes });
  }

  async deleteSandbox(id: string) {
    await this.db.delete(tables.sandboxes).where(eq(tables.sandboxes.id, id));
  }

  async settingsLog(): Promise<unknown[]> {
    const rows = await this.db
      .select()
      .from(tables.settingsLog)
      .orderBy(asc(tables.settingsLog.seq));
    return rows.map((row) => row.payload);
  }

  async appendSettings(payload: unknown) {
    await this.db.insert(tables.settingsLog).values({ payload });
  }

  async homeFiles() {
    const rows = await this.db.select().from(tables.homeFiles);
    return rows.map((row) => ({
      path: row.path,
      content: this.vault.openBuffer(row.sealed, `home:${row.path}`),
    }));
  }

  async saveHomeFiles(files: Array<{ path: string; content: Buffer }>) {
    await this.db.transaction(async (tx) => {
      for (const file of files) {
        const sealed = this.vault.seal(file.content, `home:${file.path}`);
        await tx
          .insert(tables.homeFiles)
          .values({ path: file.path, sealed })
          .onConflictDoUpdate({ target: tables.homeFiles.path, set: { sealed } });
      }
    });
  }
}
