ALTER TABLE "work_items" DROP CONSTRAINT "work_items_playbook";--> statement-breakpoint
ALTER TABLE "work_items" DROP CONSTRAINT "work_items_stage";--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "depends_on" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "independent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "origin" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "edited" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "waived" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "key" text;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "replaced_by" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "planner_id" uuid;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "planning_item_id" uuid;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "references" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD CONSTRAINT "work_plans_planner_id_room_participants_id_fk" FOREIGN KEY ("planner_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_plans" ADD CONSTRAINT "work_plans_planning_item_id_work_items_id_fk" FOREIGN KEY ("planning_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_playbook" CHECK ("work_items"."playbook" IN ('make_and_review','review','plan'));--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_stage" CHECK ("work_items"."stage" IS NULL OR "work_items"."stage" IN ('plan','make','review','finish','planning'));--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD CONSTRAINT "work_plan_items_origin" CHECK ("work_plan_items"."origin" IN ('owner','planner','split'));