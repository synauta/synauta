CREATE TABLE "native_sessions" (
	"participant_id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"runner_id" uuid NOT NULL,
	"provider_session_id" text NOT NULL,
	"delivered_upto_seq" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"credential_hash" text NOT NULL,
	"previous_hash" text,
	"previous_until" timestamp with time zone,
	"rotated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_heartbeat" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"instances" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"repository_bindings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "runners_credential_hash_unique" UNIQUE("credential_hash"),
	CONSTRAINT "runner_status" CHECK ("runners"."status" IN ('active','revoked'))
);
--> statement-breakpoint
ALTER TABLE "participant_templates" DROP CONSTRAINT "model_only_templates";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "upload_key" uuid;--> statement-breakpoint
ALTER TABLE "participant_templates" ADD COLUMN "execution_target" text DEFAULT 'server' NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "repository_binding_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "runner_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "claim_request_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "completion_hash" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "runner_event_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "runner_capabilities" jsonb;--> statement-breakpoint
ALTER TABLE "native_sessions" ADD CONSTRAINT "native_sessions_participant_id_room_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."room_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_sessions" ADD CONSTRAINT "native_sessions_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_sessions" ADD CONSTRAINT "native_sessions_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "native_sessions" ADD CONSTRAINT "native_sessions_runner_id_runners_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runners_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_run_upload" ON "attachments" USING btree ("run_id","upload_key");--> statement-breakpoint
ALTER TABLE "participant_templates" ADD CONSTRAINT "template_adapter_kind" CHECK (("participant_templates"."kind" = 'model' AND "participant_templates"."adapter" = 'openai-compatible') OR ("participant_templates"."kind" = 'agent' AND "participant_templates"."adapter" IN ('claude-agent','codex') AND "participant_templates"."execution_target" <> 'server'));