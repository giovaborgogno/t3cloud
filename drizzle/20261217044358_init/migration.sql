CREATE TABLE "berth_environments" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"project_id" text NOT NULL,
	"repo" text,
	"setup" text,
	"vars" jsonb DEFAULT '{}' NOT NULL,
	"allow" jsonb,
	"image" jsonb,
	"base_id" text,
	"status" text NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "berth_home_files" (
	"path" text PRIMARY KEY,
	"sealed" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "berth_meta" (
	"key" text PRIMARY KEY,
	"sealed" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "berth_sandboxes" (
	"id" text PRIMARY KEY,
	"environment_id" text NOT NULL,
	"name" text NOT NULL,
	"handle" text NOT NULL,
	"workspace" text NOT NULL,
	"session" boolean NOT NULL,
	"token" text NOT NULL,
	"settings_applied" integer DEFAULT 0 NOT NULL,
	"projects" jsonb DEFAULT '[]' NOT NULL,
	"threads" jsonb DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "berth_secrets" (
	"id" text PRIMARY KEY,
	"scope" text NOT NULL,
	"name" text NOT NULL,
	"mode" text NOT NULL,
	"rules" jsonb DEFAULT '[]' NOT NULL,
	"placeholder" text,
	"sealed" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "berth_secrets_scope_name_unique" UNIQUE("scope","name")
);
--> statement-breakpoint
CREATE TABLE "berth_settings_log" (
	"seq" bigserial PRIMARY KEY,
	"payload" jsonb NOT NULL
);
