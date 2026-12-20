ALTER TABLE "work_items" ADD COLUMN "finish_target" jsonb;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "finish_source_branch" text;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "accepted_revision" text;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "finish_sources" jsonb;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "finish_required_checks" jsonb;