CREATE TABLE "phone_link" (
	"organization_id" text,
	"user_id" text,
	"secret" text NOT NULL,
	"status" text NOT NULL,
	"request_id" text,
	"sent_to" text NOT NULL,
	"expires_at" timestamp with time zone,
	"asked_at" timestamp with time zone,
	"linked_at" timestamp with time zone,
	"problem" text,
	CONSTRAINT "phone_link_pkey" PRIMARY KEY("organization_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "phone_notice" (
	"thread_id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"unsent" text
);
--> statement-breakpoint
CREATE INDEX "phone_notice_owner_idx" ON "phone_notice" ("organization_id","user_id");--> statement-breakpoint
ALTER TABLE "phone_link" ADD CONSTRAINT "phone_link_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "phone_link" ADD CONSTRAINT "phone_link_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "phone_notice" ADD CONSTRAINT "phone_notice_cxQ8HgrmB4kL_fkey" FOREIGN KEY ("organization_id","user_id") REFERENCES "phone_link"("organization_id","user_id") ON DELETE CASCADE;