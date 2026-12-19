CREATE TABLE "provider_account" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"secret" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sandbox" ADD COLUMN "codex_account_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_account_owner_uidx" ON "provider_account" ("organization_id","user_id","provider");--> statement-breakpoint
ALTER TABLE "provider_account" ADD CONSTRAINT "provider_account_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "provider_account" ADD CONSTRAINT "provider_account_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;