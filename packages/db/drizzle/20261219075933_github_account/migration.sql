CREATE TABLE "github_account" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"secret" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sandbox" ADD COLUMN "github_binding" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "github_account_owner_uidx" ON "github_account" ("organization_id","user_id");--> statement-breakpoint
ALTER TABLE "github_account" ADD CONSTRAINT "github_account_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_account" ADD CONSTRAINT "github_account_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;