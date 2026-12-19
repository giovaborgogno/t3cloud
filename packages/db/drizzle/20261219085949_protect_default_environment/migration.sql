ALTER TABLE "environment" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "environment" SET "is_default" = true WHERE "name" = 'default';--> statement-breakpoint
CREATE UNIQUE INDEX "environment_default_uidx" ON "environment" ("organization_id") WHERE "is_default";