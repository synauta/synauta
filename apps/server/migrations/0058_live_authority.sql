CREATE TABLE "broker_pins" (
	"connection" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"generation" text NOT NULL,
	"fingerprint" text NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "browser_reservations" (
	"lease" uuid PRIMARY KEY NOT NULL,
	"profile" uuid NOT NULL,
	"connection" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"room" uuid NOT NULL,
	"instance" uuid NOT NULL,
	"seat" uuid NOT NULL,
	"correlation" uuid NOT NULL,
	"binding" text NOT NULL,
	"phase" text NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	CONSTRAINT "browser_reservations_profile_unique" UNIQUE("profile"),
	CONSTRAINT "browser_reservations_owner_id_unique" UNIQUE("owner_id"),
	CONSTRAINT "reservation_phase" CHECK ("browser_reservations"."phase" IN ('pending','consumed','live'))
);
--> statement-breakpoint
ALTER TABLE "broker_pins" ADD CONSTRAINT "broker_pins_connection_runners_id_fk" FOREIGN KEY ("connection") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broker_pins" ADD CONSTRAINT "broker_pins_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_reservations" ADD CONSTRAINT "browser_reservations_connection_broker_pins_connection_fk" FOREIGN KEY ("connection") REFERENCES "public"."broker_pins"("connection") ON DELETE cascade ON UPDATE no action;