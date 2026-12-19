CREATE TABLE "sandbox_plan" (
	"organization_id" text PRIMARY KEY,
	"plan" text NOT NULL,
	"cpus" integer NOT NULL,
	"memory_gb" integer NOT NULL,
	"disk_gb" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sandbox_plan" ADD CONSTRAINT "sandbox_plan_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;