CREATE TABLE "device_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"credential_hash" text NOT NULL,
	"device_name" text NOT NULL,
	"agents" jsonb NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"owner_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_requests_credential_hash_unique" UNIQUE("credential_hash"),
	CONSTRAINT "device_requests_status" CHECK ("device_requests"."status" IN ('waiting','approved','rejected')),
	CONSTRAINT "device_requests_credential_hash" CHECK ("device_requests"."credential_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "device_requests_agents" CHECK (jsonb_typeof("device_requests"."agents") = 'array' AND jsonb_array_length("device_requests"."agents") BETWEEN 1 AND 16)
);
--> statement-breakpoint
ALTER TABLE "device_requests" ADD CONSTRAINT "device_requests_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_requests_expiry" ON "device_requests" USING btree ("expires_at");