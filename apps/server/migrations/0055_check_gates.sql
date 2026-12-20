ALTER TABLE "work_items" ADD COLUMN "checks_not_required" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "check_waivers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "checks_not_required" jsonb DEFAULT '[]'::jsonb NOT NULL;