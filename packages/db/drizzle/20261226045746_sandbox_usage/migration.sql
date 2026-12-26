CREATE TABLE "sandbox_usage" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"user_id" text,
	"sandbox_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"thread_id" text,
	"kind" text NOT NULL,
	"sandbox_provider" text NOT NULL,
	"cpus" integer NOT NULL,
	"memory_gb" integer NOT NULL,
	"disk_gb" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "usage_limits" (
	"organization_id" text PRIMARY KEY,
	"max_running" integer,
	"monthly_budget_usd" double precision,
	"monthly_hours" double precision,
	"rates" jsonb DEFAULT '{}' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "sandbox_usage_open_uidx" ON "sandbox_usage" ("sandbox_id") WHERE "ended_at" is null;--> statement-breakpoint
CREATE INDEX "sandbox_usage_month_idx" ON "sandbox_usage" ("organization_id","started_at");--> statement-breakpoint
ALTER TABLE "sandbox_usage" ADD CONSTRAINT "sandbox_usage_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sandbox_usage" ADD CONSTRAINT "sandbox_usage_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "usage_limits" ADD CONSTRAINT "usage_limits_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;