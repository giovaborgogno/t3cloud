CREATE TABLE "sandbox_image" (
	"account" text,
	"name" text,
	"snapshot_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sandbox_image_pkey" PRIMARY KEY("account","name")
);
--> statement-breakpoint
ALTER TABLE "build" ADD COLUMN "sandbox_provider" text DEFAULT 'e2b' NOT NULL;--> statement-breakpoint
ALTER TABLE "sandbox" ADD COLUMN "sandbox_provider" text DEFAULT 'e2b' NOT NULL;--> statement-breakpoint
ALTER TABLE "sandbox_account" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "sandbox_account" DROP CONSTRAINT "sandbox_account_pkey";--> statement-breakpoint
ALTER TABLE "sandbox_account" ADD PRIMARY KEY ("organization_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "sandbox_account_active_uidx" ON "sandbox_account" ("organization_id") WHERE "active";