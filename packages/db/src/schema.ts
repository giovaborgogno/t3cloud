import { sql } from "drizzle-orm";
import type { SandboxProviderId, SandboxRate, SandboxSystem } from "@t3cloud/contract";
import { DEFAULT_RESOURCES } from "@t3cloud/contract/sizes";
import {
  bigserial,
  boolean,
  bytea,
  foreignKey,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { organization, user } from "./auth-schema.ts";

export * from "./auth-schema.ts";

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const organizationId = () =>
  text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });

export interface Network {
  readonly mode: "full" | "limited";
  readonly hosts: readonly string[];
  readonly packageManagers: boolean;
}

export interface ProviderSettings {
  readonly enabled: readonly string[];
}

export interface Resources {
  readonly cpus: number;
  readonly memoryGb: number;
  readonly diskGb: number;
}

export interface BuildSettings {
  readonly system?: SandboxSystem;
  readonly resources?: Resources;
  readonly name: string;
  readonly setupScript: string;
  readonly network: Network;
  readonly providers: ProviderSettings;
  readonly repositories: ReadonlyArray<{ id: string; url: string; ref: string | null; folder: string }>;
  readonly variables: ReadonlyArray<{ name: string; value: string | null; secret: boolean }>;
}

export const organizationKey = pgTable("organization_key", {
  organizationId: organizationId().primaryKey(),
  wrappedKey: text("wrapped_key").notNull(),
  createdAt: createdAt(),
  rotatedAt: timestamp("rotated_at", { withTimezone: true }),
});

export type SandboxHost = SandboxProviderId | "local";

export const sandboxAccount = pgTable(
  "sandbox_account",
  {
    organizationId: organizationId(),
    provider: text("provider").$type<SandboxProviderId>().notNull().default("e2b"),
    credentials: text("api_key").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.provider] }),
    uniqueIndex("sandbox_account_active_uidx").on(table.organizationId).where(sql`${table.active}`),
  ],
);

export const sandboxImage = pgTable(
  "sandbox_image",
  {
    account: text("account").notNull(),
    name: text("name").notNull(),
    snapshotId: text("snapshot_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.account, table.name] })],
);

export const githubAccount = pgTable(
  "github_account",
  {
    id: id(),
    organizationId: organizationId(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    secret: text("secret").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("github_account_owner_uidx").on(table.organizationId, table.userId)],
);

export const credential = pgTable(
  "credential",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    value: text("value").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("credential_name_uidx").on(table.organizationId, table.name)],
);

export const environment = pgTable(
  "environment",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    setupScript: text("setup_script").notNull().default(""),
    network: jsonb("network")
      .$type<Network>()
      .notNull()
      .default({ mode: "full", hosts: [], packageManagers: true }),
    providers: jsonb("providers").$type<ProviderSettings>().notNull().default({ enabled: ["claudeAgent", "codex"] }),
    idleMs: integer("idle_ms").notNull().default(300_000),
    system: text("system").$type<SandboxSystem>().notNull().default("linux"),
    resources: jsonb("resources").$type<Resources>().notNull().default(DEFAULT_RESOURCES),
    sandboxProvider: text("sandbox_provider").$type<SandboxProviderId>(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("environment_name_uidx").on(table.organizationId, table.name),
    uniqueIndex("environment_default_uidx").on(table.organizationId).where(sql`${table.isDefault}`),
  ],
);

export const environmentRepository = pgTable(
  "environment_repository",
  {
    id: id(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environment.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    url: text("url").notNull(),
    ref: text("ref"),
    folder: text("folder").notNull(),
  },
  (table) => [uniqueIndex("environment_repository_folder_uidx").on(table.environmentId, table.folder)],
);

export const environmentVariable = pgTable(
  "environment_variable",
  {
    id: id(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environment.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    value: text("value").notNull(),
    secret: boolean("secret").notNull().default(false),
  },
  (table) => [uniqueIndex("environment_variable_name_uidx").on(table.environmentId, table.name)],
);

export type BuildStatus = "queued" | "running" | "ready" | "failed" | "canceled";

export const build = pgTable(
  "build",
  {
    id: id(),
    organizationId: organizationId(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environment.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    status: text("status").$type<BuildStatus>().notNull().default("queued"),
    settings: jsonb("settings").$type<BuildSettings>().notNull(),
    sandboxProvider: text("sandbox_provider").$type<SandboxHost>().notNull().default("e2b"),
    snapshotRef: text("snapshot_ref"),
    accountFingerprint: text("account_fingerprint"),
    templateRef: text("template_ref"),
    t3Version: text("t3_version"),
    manifest: jsonb("manifest").$type<unknown>(),
    error: text("error"),
    startedBy: text("started_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("build_number_uidx").on(table.environmentId, table.number)],
);

export const buildLog = pgTable(
  "build_log",
  {
    sequence: bigserial("sequence", { mode: "number" }).primaryKey(),
    buildId: text("build_id")
      .notNull()
      .references(() => build.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    at: createdAt(),
  },
  (table) => [index("build_log_build_idx").on(table.buildId, table.sequence)],
);

export const pairingToken = pgTable("pairing_token", {
  id: id(),
  organizationId: organizationId(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export type LinkAccess = "read-only" | "approval-required" | "auto-accept-edits" | "auto" | "full-access";

export const connection = pgTable(
  "connection",
  {
    id: id(),
    organizationId: organizationId(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    clientLabel: text("client_label"),
    clientDeviceType: text("client_device_type"),
    tokenHash: text("token_hash").notNull().unique(),
    scopes: jsonb("scopes").$type<string[]>().notNull(),
    linkAccess: text("link_access").$type<LinkAccess>(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [index("connection_user_idx").on(table.organizationId, table.userId)],
);

export const thread = pgTable(
  "thread",
  {
    id: text("id").primaryKey(),
    organizationId: organizationId(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environment.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    buildId: text("build_id").references(() => build.id, { onDelete: "set null" }),
    linkId: text("link_id").references(() => connection.id, { onDelete: "set null" }),
    shell: jsonb("shell").$type<Record<string, unknown>>(),
    title: text("title"),
    archived: boolean("archived").notNull().default(false),
    createdAt: createdAt(),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("thread_environment_idx").on(table.organizationId, table.environmentId)],
);

export const innerThread = pgTable(
  "inner_thread",
  {
    id: text("id").notNull(),
    sandboxThreadId: text("sandbox_thread_id")
      .notNull()
      .references(() => thread.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.id, table.sandboxThreadId] }), index("inner_thread_sandbox_idx").on(table.sandboxThreadId)],
);

export const conversation = pgTable("conversation", {
  threadId: text("thread_id")
    .primaryKey()
    .references(() => thread.id, { onDelete: "cascade" }),
  organizationId: organizationId(),
  sequence: integer("sequence").notNull(),
  eventLogId: text("event_log_id"),
  recent: bytea("recent").notNull(),
  complete: bytea("complete"),
  savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
});

export const t3Settings = pgTable(
  "t3_settings",
  {
    id: id(),
    organizationId: organizationId(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    settings: text("settings"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("t3_settings_owner_uidx").on(table.organizationId, table.userId)],
);

export const mcpGrant = pgTable(
  "mcp_grant",
  {
    id: id(),
    organizationId: organizationId(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    secret: text("secret").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("mcp_grant_owner_uidx").on(table.organizationId, table.userId, table.key)],
);

export type SandboxState = "starting" | "awake" | "asleep" | "deleting" | "gone" | "failed";

export const sandbox = pgTable(
  "sandbox",
  {
    id: id(),
    organizationId: organizationId(),
    threadId: text("thread_id").references(() => thread.id, { onDelete: "set null" }),
    buildId: text("build_id").references(() => build.id, { onDelete: "set null" }),
    sandboxProvider: text("sandbox_provider").$type<SandboxHost>().notNull().default("e2b"),
    accountFingerprint: text("account_fingerprint"),
    providerRef: text("provider_ref"),
    root: text("root").notNull(),
    state: text("state").$type<SandboxState>().notNull().default("starting"),
    t3Token: text("t3_token"),
    codexAccountId: text("codex_account_id"),
    githubBinding: jsonb("github_binding").$type<{ accountId: string }>(),
    lastError: text("last_error"),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    lastWakeAt: timestamp("last_wake_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("sandbox_thread_uidx").on(table.threadId),
    index("sandbox_state_idx").on(table.state),
  ],
);

export type ProviderModel = { slug: string; name: string; isDefault: boolean; isCustom: false; capabilities: null };

export const providerAccount = pgTable(
  "provider_account",
  {
    id: id(),
    organizationId: organizationId(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"codex" | "claudeAgent">().notNull(),
    secret: text("secret").notNull(),
    models: jsonb("models").$type<ProviderModel[]>(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("provider_account_owner_uidx").on(table.organizationId, table.userId, table.provider)],
);

export interface ScheduledRun {
  readonly commandId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly launched: boolean;
  readonly trigger: "scheduled" | "manual";
  readonly dueAt: string | null;
}

export const scheduledTask = pgTable(
  "scheduled_task",
  {
    organizationId: organizationId(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    projectId: text("project_id").notNull(),
    threadId: text("thread_id").references(() => thread.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    schedule: jsonb("schedule").$type<Record<string, unknown> & { type: string }>().notNull(),
    options: jsonb("options").$type<Record<string, unknown>>().notNull(),
    threadMode: text("thread_mode").$type<"new_thread" | "continue" | "fresh_session">().notNull(),
    sendMode: text("send_mode").$type<"queue" | "auto">().notNull(),
    enabled: boolean("enabled").notNull(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastRunStatus: text("last_run_status").$type<"never" | "running" | "succeeded" | "failed">().notNull().default("never"),
    lastRunError: text("last_run_error"),
    lastRunQueued: boolean("last_run_queued").notNull().default(false),
    lastRunInProgress: boolean("last_run_in_progress").notNull().default(false),
    run: jsonb("run").$type<ScheduledRun>(),
    runCount: integer("run_count").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.userId, table.id] }),
    index("scheduled_task_due_idx").on(table.nextRunAt),
    index("scheduled_task_thread_idx").on(table.threadId),
  ],
);

export const phoneLink = pgTable(
  "phone_link",
  {
    organizationId: organizationId(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    secret: text("secret").notNull(),
    status: text("status").$type<"asking" | "on" | "off" | "failed">().notNull(),
    requestId: text("request_id"),
    sentTo: text("sent_to").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    linkedAt: timestamp("linked_at", { withTimezone: true }),
    problem: text("problem"),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.userId] })],
);

export const phoneNotice = pgTable(
  "phone_notice",
  {
    threadId: text("thread_id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    userId: text("user_id").notNull(),
    key: text("key").notNull(),
    unsent: text("unsent"),
  },
  (table) => [
    foreignKey({ columns: [table.organizationId, table.userId], foreignColumns: [phoneLink.organizationId, phoneLink.userId] }).onDelete("cascade"),
    index("phone_notice_owner_idx").on(table.organizationId, table.userId),
  ],
);

export type UsageKind = "thread" | "prepared" | "build";

export const sandboxUsage = pgTable(
  "sandbox_usage",
  {
    id: id(),
    organizationId: organizationId(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    sandboxId: text("sandbox_id").notNull(),
    environmentId: text("environment_id").notNull(),
    threadId: text("thread_id"),
    kind: text("kind").$type<UsageKind>().notNull(),
    sandboxProvider: text("sandbox_provider").$type<SandboxHost>().notNull(),
    cpus: integer("cpus").notNull(),
    memoryGb: integer("memory_gb").notNull(),
    diskGb: integer("disk_gb").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("sandbox_usage_open_uidx").on(table.sandboxId).where(sql`${table.endedAt} is null`),
    index("sandbox_usage_month_idx").on(table.organizationId, table.startedAt),
  ],
);

export const usageLimits = pgTable("usage_limits", {
  organizationId: organizationId().primaryKey(),
  maxRunning: integer("max_running"),
  monthlyBudgetUsd: doublePrecision("monthly_budget_usd"),
  monthlyHours: doublePrecision("monthly_hours"),
  rates: jsonb("rates").$type<Partial<Record<SandboxProviderId, SandboxRate>>>().notNull().default({}),
  updatedAt: updatedAt(),
});
