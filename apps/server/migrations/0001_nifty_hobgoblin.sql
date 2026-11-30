CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"author_kind" text NOT NULL,
	"author" text NOT NULL,
	"body" text NOT NULL,
	"reply_to" uuid,
	"run_id" uuid,
	"late" boolean DEFAULT false NOT NULL,
	"request_key" text,
	"request_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_author_kind" CHECK ("messages"."author_kind" IN ('human','participant','system'))
);
--> statement-breakpoint
CREATE TABLE "participant_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'model' NOT NULL,
	"adapter" text DEFAULT 'openai-compatible' NOT NULL,
	"provider_ref" text NOT NULL,
	"model" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "model_only_templates" CHECK ("participant_templates"."kind" = 'model' AND "participant_templates"."adapter" = 'openai-compatible')
);
--> statement-breakpoint
CREATE TABLE "room_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"position" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "participant_handle" CHECK ("room_participants"."handle" ~ '^[a-z][a-z0-9_-]{0,31}$' AND "room_participants"."handle" <> 'all')
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"mode" text DEFAULT 'human_only' NOT NULL,
	"limits" jsonb NOT NULL,
	"next_seq" integer DEFAULT 0 NOT NULL,
	"next_run_seq" integer DEFAULT 0 NOT NULL,
	"summary" jsonb,
	"summary_upto_seq" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rooms_status" CHECK ("rooms"."status" IN ('active','archived')),
	CONSTRAINT "rooms_human_only" CHECK ("rooms"."mode" = 'human_only')
);
--> statement-breakpoint
CREATE TABLE "run_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"participant_id" uuid NOT NULL,
	"trigger_message_id" uuid NOT NULL,
	"chain_id" uuid NOT NULL,
	"parent_run_id" uuid,
	"idempotency_key" text NOT NULL,
	"queue_seq" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"context_from_seq" integer,
	"context_upto_seq" integer,
	"context_snapshot" jsonb,
	"lease_expires_at" timestamp with time zone,
	"fencing_token" integer DEFAULT 0 NOT NULL,
	"usage" jsonb,
	"metering" text DEFAULT 'unmetered' NOT NULL,
	"error_code" text,
	"result_message_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "runs_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "runs_status" CHECK ("runs"."status" IN ('queued','running','succeeded','failed','cancelled','interrupted'))
);
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participant_templates" ADD CONSTRAINT "participant_templates_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_participants" ADD CONSTRAINT "room_participants_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_participants" ADD CONSTRAINT "room_participants_template_id_participant_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."participant_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_events" ADD CONSTRAINT "run_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_participant_id_room_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_trigger_message_id_messages_id_fk" FOREIGN KEY ("trigger_message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "messages_room_seq" ON "messages" USING btree ("room_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_request_key" ON "messages" USING btree ("room_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "room_handle_unique" ON "room_participants" USING btree ("room_id","handle");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_room_order" ON "runs" USING btree ("room_id","queue_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "one_running_run_per_room" ON "runs" USING btree ("room_id") WHERE "runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "runs_dispatch" ON "runs" USING btree ("status","room_id","queue_seq");--> statement-breakpoint
-- Transcript and audit records are append-only even outside the application.
CREATE FUNCTION synauta_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append_only_record' USING ERRCODE = '23000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER messages_append_only BEFORE UPDATE OR DELETE ON messages FOR EACH ROW EXECUTE FUNCTION synauta_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER run_events_append_only BEFORE UPDATE OR DELETE ON run_events FOR EACH ROW EXECUTE FUNCTION synauta_reject_mutation();
