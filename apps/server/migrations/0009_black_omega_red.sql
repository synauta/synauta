CREATE TABLE "agent_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"room_id" uuid,
	"code_hash" text NOT NULL,
	"credential_hash" text,
	"device_name" text,
	"agents" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"runner_id" uuid,
	"registrations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_pairings_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "agent_pairings_credential_hash_unique" UNIQUE("credential_hash"),
	CONSTRAINT "agent_pairings_status" CHECK ("agent_pairings"."status" IN ('waiting','review','approved','rejected')),
	CONSTRAINT "agent_pairings_code_hash" CHECK ("agent_pairings"."code_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "agent_pairings_credential_hash" CHECK ("agent_pairings"."credential_hash" IS NULL OR "agent_pairings"."credential_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "agent_pairings_agents" CHECK (jsonb_typeof("agent_pairings"."agents") = 'array' AND jsonb_array_length("agent_pairings"."agents") <= 16)
);
--> statement-breakpoint
ALTER TABLE "agent_pairings" ADD CONSTRAINT "agent_pairings_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_pairings" ADD CONSTRAINT "agent_pairings_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_pairings" ADD CONSTRAINT "agent_pairings_runner_id_runners_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_pairings_owner" ON "agent_pairings" USING btree ("owner_id");