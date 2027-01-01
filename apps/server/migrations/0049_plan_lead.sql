ALTER TABLE "work_items" DROP CONSTRAINT "work_items_playbook";--> statement-breakpoint
ALTER TABLE "work_items" DROP CONSTRAINT "work_items_stage";--> statement-breakpoint
ALTER TABLE "work_plan_items" DROP CONSTRAINT "work_plan_items_origin";--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "lead_id" uuid;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "integration" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "lead_ask" jsonb;--> statement-breakpoint
ALTER TABLE "work_plans" ADD CONSTRAINT "work_plans_lead_id_room_participants_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_playbook" CHECK ("work_items"."playbook" IN ('make_and_review','review','plan','lead'));--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_stage" CHECK ("work_items"."stage" IS NULL OR "work_items"."stage" IN ('plan','make','review','finish','planning','lead'));--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD CONSTRAINT "work_plan_items_origin" CHECK ("work_plan_items"."origin" IN ('owner','planner','split','lead'));