ALTER TABLE "work_plans" DROP CONSTRAINT "work_plans_state";--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "criteria" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_outcome" CHECK ("work_items"."outcome" IS NULL OR "work_items"."outcome" IN ('completed','blocked','needs_you','ended_unmet'));--> statement-breakpoint
ALTER TABLE "work_plans" ADD CONSTRAINT "work_plans_state" CHECK ("work_plans"."state" IN ('draft','running','paused','done','completed','stopped'));--> statement-breakpoint
UPDATE "work_items" SET "outcome" = CASE
  WHEN "state" = 'accepted' THEN 'completed'
  WHEN "state" IN ('stopped','failed') THEN 'ended_unmet'
  WHEN "state" = 'waiting_for_you' AND "pending"->>'kind' = 'blocked' THEN 'blocked'
  WHEN "state" = 'waiting_for_you' AND "pending"->>'kind' = 'limit' THEN 'ended_unmet'
  WHEN "state" IN ('waiting_for_you','ready_for_you') THEN 'needs_you'
  ELSE NULL END;
