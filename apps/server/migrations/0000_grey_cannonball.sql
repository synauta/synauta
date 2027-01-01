CREATE TABLE "owners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"display_name" text NOT NULL,
	"auth_identity" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "owners_auth_identity_unique" UNIQUE("auth_identity"),
	CONSTRAINT "owners_display_name_length" CHECK (char_length("owners"."display_name") between 1 and 100)
);
