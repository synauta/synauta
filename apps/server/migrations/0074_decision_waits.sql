ALTER TABLE "work_items" ADD COLUMN "waiting_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "final_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "waiting_since" timestamp with time zone;--> statement-breakpoint
UPDATE work_items w SET waiting_since = (
  SELECT max(e.created_at) FROM work_events e WHERE e.work_item_id=w.id AND e.type='state'
  AND e.detail->>'state'=w.state
) WHERE w.state IN ('waiting_for_you','ready_for_you');--> statement-breakpoint
UPDATE work_plans SET waiting_since=paused_at WHERE state='paused';
