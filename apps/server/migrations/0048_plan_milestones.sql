ALTER TABLE "work_plan_items" ADD COLUMN "milestone" text;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "milestone_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "autonomy" text DEFAULT 'every_step' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "pauses" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "paused_seconds" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD CONSTRAINT "work_plans_autonomy" CHECK ("work_plans"."autonomy" IN ('milestones','every_step'));