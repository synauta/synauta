DROP INDEX "allocated_repository";--> statement-breakpoint
DROP INDEX "allocated_room";--> statement-breakpoint
DROP INDEX "one_running_run_per_room";--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD COLUMN "parallel" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD COLUMN "shared_repository" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_bindings" ADD COLUMN "separate_copies" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "parallel_items" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "parallel" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "exclusive_repository" ON "execution_allocations" USING btree ("owner_id","repository_binding_id") WHERE "execution_allocations"."released_at" IS NULL AND NOT "execution_allocations"."shared_repository";--> statement-breakpoint
CREATE UNIQUE INDEX "ordinary_room" ON "execution_allocations" USING btree ("room_id") WHERE "execution_allocations"."released_at" IS NULL AND NOT "execution_allocations"."parallel";--> statement-breakpoint
CREATE UNIQUE INDEX "one_ordinary_run_per_room" ON "runs" USING btree ("room_id") WHERE "runs"."status" = 'running' AND NOT "runs"."parallel";--> statement-breakpoint
CREATE UNIQUE INDEX "one_running_run_per_participant" ON "runs" USING btree ("participant_id") WHERE "runs"."status" = 'running';--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_parallel_items" CHECK ("rooms"."parallel_items" BETWEEN 1 AND 6);--> statement-breakpoint
-- Turns of independent items that run or are held during the upgrade count toward the limit from the start.
UPDATE "runs" SET "parallel"=true WHERE "status"='running' AND EXISTS (SELECT 1 FROM "task_attempts" a JOIN "tasks" t ON t."id"=a."task_id" JOIN "work_turns" w ON w."task_id" IN (t."id",t."root_task_id") JOIN "work_plan_items" i ON i."work_item_id"=w."work_item_id" WHERE a."chain_id"="runs"."chain_id" AND i."independent" AND w."stage"<>'finish');--> statement-breakpoint
UPDATE "execution_allocations" SET "parallel"=true WHERE "released_at" IS NULL AND EXISTS (SELECT 1 FROM "runs" q JOIN "task_attempts" a ON a."chain_id"=q."chain_id" JOIN "tasks" t ON t."id"=a."task_id" JOIN "work_turns" w ON w."task_id" IN (t."id",t."root_task_id") JOIN "work_plan_items" i ON i."work_item_id"=w."work_item_id" WHERE q."id"="execution_allocations"."run_id" AND i."independent" AND w."stage"<>'finish');
