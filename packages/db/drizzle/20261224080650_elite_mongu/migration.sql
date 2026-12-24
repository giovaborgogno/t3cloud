ALTER TABLE "connection" ADD COLUMN "link_access" text;--> statement-breakpoint
ALTER TABLE "thread" ADD COLUMN "link_id" text;--> statement-breakpoint
ALTER TABLE "thread" ADD CONSTRAINT "thread_link_id_connection_id_fkey" FOREIGN KEY ("link_id") REFERENCES "connection"("id") ON DELETE SET NULL;