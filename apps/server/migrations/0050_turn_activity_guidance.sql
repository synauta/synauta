CREATE TABLE "run_guidance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"work_item_id" uuid,
	"text" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "run_guidance_state" CHECK ("run_guidance"."state" IN ('pending','delivered'))
);
--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "activity" jsonb;--> statement-breakpoint
ALTER TABLE "run_guidance" ADD CONSTRAINT "run_guidance_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_guidance" ADD CONSTRAINT "run_guidance_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_guidance" ADD CONSTRAINT "run_guidance_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_guidance_run" ON "run_guidance" USING btree ("run_id");