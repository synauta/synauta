CREATE TABLE "work_plan_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"work_item_id" uuid,
	"source_item_id" uuid,
	"participant_id" uuid,
	"assistant" jsonb,
	"request" jsonb NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"repeats" uuid,
	"change" jsonb,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"touched" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"waited" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"refusals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"changes_goal" boolean DEFAULT false NOT NULL,
	"insisted" boolean DEFAULT false NOT NULL,
	"reviewer_id" uuid,
	"state" text DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "work_plan_changes_work_item_id_unique" UNIQUE("work_item_id"),
	CONSTRAINT "work_plan_changes_state" CHECK ("work_plan_changes"."state" IN ('queued','open','applied','refused','declined'))
);
--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plan_changes" ADD CONSTRAINT "work_plan_changes_plan_id_work_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."work_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_plan_changes" ADD CONSTRAINT "work_plan_changes_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_plan_changes" ADD CONSTRAINT "work_plan_changes_source_item_id_work_items_id_fk" FOREIGN KEY ("source_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_plan_changes" ADD CONSTRAINT "work_plan_changes_participant_id_room_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_plan_changes" ADD CONSTRAINT "work_plan_changes_reviewer_id_room_participants_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_plan_changes_plan" ON "work_plan_changes" USING btree ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_plan_changes_one_open" ON "work_plan_changes" USING btree ("plan_id") WHERE "work_plan_changes"."state" = 'open';