ALTER TABLE "work_plan_items" ADD COLUMN "wait_for_me" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "reviewer_id" uuid;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "goal_page" jsonb;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "confirmed" jsonb;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "exploring" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "decisions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD CONSTRAINT "work_plans_reviewer_id_room_participants_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
UPDATE "work_plan_items" SET "wait_for_me" = true WHERE "milestone" IS NOT NULL;
