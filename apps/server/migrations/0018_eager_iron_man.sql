CREATE TABLE "admission_rounds" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"round" integer DEFAULT 0 NOT NULL,
	"pending" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admission_rounds" ADD CONSTRAINT "admission_rounds_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;