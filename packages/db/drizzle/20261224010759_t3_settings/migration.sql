CREATE TABLE "t3_settings" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"settings" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "t3_settings_owner_uidx" ON "t3_settings" ("organization_id","user_id");--> statement-breakpoint
ALTER TABLE "t3_settings" ADD CONSTRAINT "t3_settings_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "t3_settings" ADD CONSTRAINT "t3_settings_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;