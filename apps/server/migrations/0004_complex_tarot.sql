CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"message_id" uuid,
	"direction" text DEFAULT 'in' NOT NULL,
	"filename" text NOT NULL,
	"media_type" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text,
	"storage_key" uuid NOT NULL,
	"state" text DEFAULT 'uploading' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachments_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "attachment_size" CHECK ("attachments"."size" >= 0 AND "attachments"."size" <= 20971520),
	CONSTRAINT "attachment_direction" CHECK ("attachments"."direction" IN ('in','out')),
	CONSTRAINT "attachment_state" CHECK ("attachments"."state" IN ('uploading','ready') AND ("attachments"."state" <> 'ready' OR ("attachments"."sha256" IS NOT NULL AND "attachments"."sha256" ~ '^[a-f0-9]{64}$'))),
	CONSTRAINT "attachment_link_ready" CHECK ("attachments"."message_id" IS NULL OR "attachments"."state" = 'ready'),
	CONSTRAINT "attachment_filename" CHECK (char_length("attachments"."filename") BETWEEN 1 AND 255)
);
--> statement-breakpoint
ALTER TABLE "participant_templates" ADD COLUMN "image_input" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "participant_templates" ADD COLUMN "file_input" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_message" ON "attachments" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "attachments_owner" ON "attachments" USING btree ("owner_id");