ALTER TABLE "council_sessions" ADD COLUMN "reserved_budget_usd" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "task_schedules" ADD COLUMN "council" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "council_schedule_owner" ON "task_schedules" USING btree ("owner_id") WHERE "task_schedules"."council" IS NOT NULL AND "task_schedules"."status"<>'archived';