CREATE TABLE "execution_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"runner_id" uuid NOT NULL,
	"instance_id" uuid NOT NULL,
	"repository_binding_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolution" text,
	CONSTRAINT "execution_allocations_run_id_unique" UNIQUE("run_id")
);
--> statement-breakpoint
CREATE TABLE "repository_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "runners" ADD COLUMN "capacity_policy" jsonb DEFAULT '{"connector":6,"agents":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "runners" ADD COLUMN "capacity_advertisement" jsonb;--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD CONSTRAINT "execution_allocations_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD CONSTRAINT "execution_allocations_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD CONSTRAINT "execution_allocations_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD CONSTRAINT "execution_allocations_runner_id_runners_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD CONSTRAINT "execution_allocations_instance_id_participant_templates_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."participant_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD CONSTRAINT "execution_allocations_repository_binding_id_repository_bindings_id_fk" FOREIGN KEY ("repository_binding_id") REFERENCES "public"."repository_bindings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_allocations" ADD CONSTRAINT "execution_allocations_resolved_by_owners_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_bindings" ADD CONSTRAINT "repository_bindings_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "allocated_repository" ON "execution_allocations" USING btree ("owner_id","repository_binding_id") WHERE "execution_allocations"."released_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "allocated_room" ON "execution_allocations" USING btree ("room_id") WHERE "execution_allocations"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "allocated_capacity" ON "execution_allocations" USING btree ("owner_id","runner_id","instance_id") WHERE "execution_allocations"."released_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "repository_binding_owner_name" ON "repository_bindings" USING btree ("owner_id","name");