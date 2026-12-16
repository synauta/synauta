CREATE TABLE "work_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_item_id" uuid NOT NULL,
	"type" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"title" text NOT NULL,
	"brief" text NOT NULL,
	"acceptance" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"playbook" text NOT NULL,
	"playbook_snapshot" jsonb NOT NULL,
	"maker_id" uuid,
	"reviewer_ids" jsonb NOT NULL,
	"plan_first" boolean DEFAULT false NOT NULL,
	"finish_instruction" text,
	"references" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"limits" jsonb NOT NULL,
	"state" text NOT NULL,
	"stage" text,
	"round" integer DEFAULT 1 NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"pending" jsonb,
	"next_turn" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_items_playbook" CHECK ("work_items"."playbook" IN ('make_and_review','review')),
	CONSTRAINT "work_items_state" CHECK ("work_items"."state" IN ('queued','working','waiting_for_agent','waiting_for_you','ready_for_you','finishing','accepted','stopped','failed')),
	CONSTRAINT "work_items_stage" CHECK ("work_items"."stage" IS NULL OR "work_items"."stage" IN ('plan','make','review','finish'))
);
--> statement-breakpoint
CREATE TABLE "work_turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"work_item_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"stage" text NOT NULL,
	"role" text NOT NULL,
	"participant_id" uuid NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"result" jsonb,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "work_turns_task_id_unique" UNIQUE("task_id"),
	CONSTRAINT "work_turns_state" CHECK ("work_turns"."state" IN ('open','done','failed','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "work_events" ADD CONSTRAINT "work_events_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_maker_id_room_participants_id_fk" FOREIGN KEY ("maker_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_turns" ADD CONSTRAINT "work_turns_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_turns" ADD CONSTRAINT "work_turns_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_turns" ADD CONSTRAINT "work_turns_participant_id_room_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_events_item" ON "work_events" USING btree ("work_item_id");--> statement-breakpoint
CREATE INDEX "work_items_room" ON "work_items" USING btree ("room_id");--> statement-breakpoint
CREATE INDEX "work_items_owner_state" ON "work_items" USING btree ("owner_id","state");--> statement-breakpoint
CREATE INDEX "work_turns_item" ON "work_turns" USING btree ("work_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_turns_one_open" ON "work_turns" USING btree ("work_item_id") WHERE "work_turns"."state" = 'open';