import {
  bigserial,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

export interface SecretRule {
  host: string;
  header: string;
  format: string;
}

export const environments = pgTable("berth_environments", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  projectId: text("project_id").notNull(),
  repo: text("repo"),
  setup: text("setup"),
  vars: jsonb("vars").$type<Record<string, string>>().notNull().default({}),
  allow: jsonb("allow").$type<string[]>(),
  image: jsonb("image").$type<{ id: string; workspace: string }>(),
  baseId: text("base_id"),
  status: text("status").$type<"building" | "ready" | "failed">().notNull(),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const secrets = pgTable(
  "berth_secrets",
  {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    name: text("name").notNull(),
    mode: text("mode").$type<"inside" | "outbound">().notNull(),
    rules: jsonb("rules").$type<SecretRule[]>().notNull().default([]),
    placeholder: text("placeholder"),
    sealed: text("sealed").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.scope, table.name)],
);

export const sandboxes = pgTable("berth_sandboxes", {
  id: text("id").primaryKey(),
  environmentId: text("environment_id").notNull(),
  name: text("name").notNull(),
  handle: text("handle").notNull(),
  workspace: text("workspace").notNull(),
  session: boolean("session").notNull(),
  token: text("token").notNull(),
  settingsApplied: integer("settings_applied").notNull().default(0),
  projects: jsonb("projects").$type<unknown[]>().notNull().default([]),
  threads: jsonb("threads").$type<unknown[]>().notNull().default([]),
});

export const settingsLog = pgTable("berth_settings_log", {
  seq: bigserial("seq", { mode: "number" }).primaryKey(),
  payload: jsonb("payload").notNull(),
});

export const homeFiles = pgTable("berth_home_files", {
  path: text("path").primaryKey(),
  sealed: text("sealed").notNull(),
});

export const meta = pgTable("berth_meta", {
  key: text("key").primaryKey(),
  sealed: text("sealed").notNull(),
});
