CREATE TABLE "conversation" (
	"thread_id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"event_log_id" text,
	"recent" bytea NOT NULL,
	"complete" bytea,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_thread_id_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "thread"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;