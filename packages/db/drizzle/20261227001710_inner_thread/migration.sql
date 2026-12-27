CREATE TABLE "inner_thread" (
	"id" text,
	"sandbox_thread_id" text,
	CONSTRAINT "inner_thread_pkey" PRIMARY KEY("id","sandbox_thread_id")
);
--> statement-breakpoint
CREATE INDEX "inner_thread_sandbox_idx" ON "inner_thread" ("sandbox_thread_id");--> statement-breakpoint
ALTER TABLE "inner_thread" ADD CONSTRAINT "inner_thread_sandbox_thread_id_thread_id_fkey" FOREIGN KEY ("sandbox_thread_id") REFERENCES "thread"("id") ON DELETE CASCADE;