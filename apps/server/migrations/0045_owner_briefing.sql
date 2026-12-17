ALTER TABLE "rooms" ADD COLUMN "briefing_language" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "briefing" jsonb;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "briefing" jsonb;--> statement-breakpoint
ALTER TABLE "work_turns" ADD COLUMN "briefing_language" text;