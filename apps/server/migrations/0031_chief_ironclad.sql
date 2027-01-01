CREATE TABLE "browser_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" uuid,
	"csrf" text NOT NULL,
	"key_tag" text NOT NULL,
	"authenticated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "browser_sessions_expiry" ON "browser_sessions" USING btree ("expires_at");