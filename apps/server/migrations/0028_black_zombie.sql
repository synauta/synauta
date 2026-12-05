CREATE TABLE "daily_digests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"date" text NOT NULL,
	"cutoff" timestamp with time zone NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"kind" text NOT NULL,
	"channel" text NOT NULL,
	"target_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"fence" uuid,
	"lease_until" timestamp with time zone,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_attempt_at" timestamp with time zone,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_status" CHECK ("notification_deliveries"."status" IN ('pending','sending','sent','failed','cancelled')),
	CONSTRAINT "notification_channel" CHECK ("notification_deliveries"."channel" IN ('email','webhook')),
	CONSTRAINT "notification_attempts" CHECK ("notification_deliveries"."attempts" BETWEEN 0 AND 6)
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"email_since" timestamp with time zone,
	"webhook_since" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "daily_digests" ADD CONSTRAINT "daily_digests_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "digest_owner_day" ON "daily_digests" USING btree ("owner_id","date");--> statement-breakpoint
CREATE INDEX "digest_owner_cutoff" ON "daily_digests" USING btree ("owner_id","cutoff");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_event_channel" ON "notification_deliveries" USING btree ("owner_id","event_key","channel");--> statement-breakpoint
CREATE INDEX "notification_due" ON "notification_deliveries" USING btree ("status","next_attempt_at");