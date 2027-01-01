CREATE TABLE "advisor_threads" (
	"decision_id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"question" text NOT NULL,
	"override_id" uuid,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"closed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"job_id" uuid,
	"runner_id" uuid,
	"participant_id" uuid,
	"claimed" boolean DEFAULT false NOT NULL,
	"deadline" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "advisor_id" uuid;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "decision_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "decision_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "advisor_threads" ADD CONSTRAINT "advisor_threads_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "advisor_target" ON "advisor_threads" USING btree ("room_id","kind","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "advisor_job" ON "advisor_threads" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "advisor_queue" ON "advisor_threads" USING btree ("runner_id") WHERE "advisor_threads"."job_id" IS NOT NULL;