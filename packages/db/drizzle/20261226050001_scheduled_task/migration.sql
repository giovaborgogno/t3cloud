CREATE TABLE "scheduled_task" (
	"organization_id" text,
	"user_id" text,
	"id" text,
	"project_id" text NOT NULL,
	"thread_id" text,
	"content" text NOT NULL,
	"schedule" jsonb NOT NULL,
	"options" jsonb NOT NULL,
	"thread_mode" text NOT NULL,
	"send_mode" text NOT NULL,
	"enabled" boolean NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_run_status" text DEFAULT 'never' NOT NULL,
	"last_run_error" text,
	"last_run_queued" boolean DEFAULT false NOT NULL,
	"last_run_in_progress" boolean DEFAULT false NOT NULL,
	"run" jsonb,
	"run_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduled_task_pkey" PRIMARY KEY("organization_id","user_id","id")
);
--> statement-breakpoint
CREATE INDEX "scheduled_task_due_idx" ON "scheduled_task" ("next_run_at");--> statement-breakpoint
CREATE INDEX "scheduled_task_thread_idx" ON "scheduled_task" ("thread_id");--> statement-breakpoint
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "scheduled_task" ADD CONSTRAINT "scheduled_task_thread_id_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "thread"("id") ON DELETE CASCADE;