CREATE TABLE "contitext_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"binding" uuid NOT NULL,
	"connection" uuid NOT NULL,
	"project" text NOT NULL,
	"event_key" text NOT NULL,
	"kind" text NOT NULL,
	"actor" jsonb NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"failure" text,
	"written_at" timestamp with time zone,
	"entry_id" text
);
--> statement-breakpoint
ALTER TABLE "contitext_links" ADD COLUMN "connection_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "contitext_connection" uuid;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "record_milestones" boolean;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "contitext_binding" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "contitext_outbox" ADD CONSTRAINT "contitext_outbox_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contitext_event" ON "contitext_outbox" USING btree ("room_id","event_key");--> statement-breakpoint
CREATE INDEX "contitext_due" ON "contitext_outbox" USING btree ("due_at") WHERE "contitext_outbox"."written_at" IS NULL;--> statement-breakpoint
CREATE INDEX "contitext_receipts" ON "contitext_outbox" USING btree ("room_id","binding","written_at");--> statement-breakpoint
ALTER TABLE "contitext_links" ADD CONSTRAINT "contitext_links_connection_id_unique" UNIQUE("connection_id");--> statement-breakpoint
-- Stable across disconnect and reconnect for this workspace, endpoint and account only.
UPDATE contitext_links SET connection_id=left(encode(sha256(convert_to(jsonb_build_array(owner_id,api_url,account)::text,'UTF8')),'hex'),32)::uuid;
--> statement-breakpoint
-- Existing rooms stay undecided, even after resolving a short name.
UPDATE rooms r SET contitext_connection=l.connection_id FROM contitext_links l
WHERE r.owner_id=l.owner_id AND r.contitext_project IS NOT NULL;
