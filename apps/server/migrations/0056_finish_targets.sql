ALTER TABLE "work_items" ADD COLUMN "finish_target" jsonb;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "finish_source_branch" text;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "accepted_revision" text;