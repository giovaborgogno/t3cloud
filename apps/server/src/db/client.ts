import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import { fileURLToPath } from "node:url";
import { relations } from "./relations.ts";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

export function openDatabase(url: string) {
  return drizzle(url, { relations });
}

export type Database = ReturnType<typeof openDatabase>;

export async function migrateDatabase(db: Database) {
  await migrate(db, { migrationsFolder });
}
