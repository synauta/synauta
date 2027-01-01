CREATE TABLE "governance_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"revision_id" uuid,
	"kind" text NOT NULL,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "governance_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"commit_sha" text NOT NULL,
	"merged_by" text NOT NULL,
	"pull_request" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"activated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "governance_revision_sha" CHECK ("governance_revisions"."commit_sha" ~ '^[a-f0-9]{40}$')
);
--> statement-breakpoint
CREATE TABLE "governance_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"config" jsonb NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"active_revision_id" uuid,
	"checked_at" timestamp with time zone,
	"last_error" text,
	"poll_after" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_revision_id_governance_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."governance_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "governance_revisions" ADD CONSTRAINT "governance_revisions_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "governance_revisions" ADD CONSTRAINT "governance_revisions_source_id_governance_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."governance_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "governance_sources" ADD CONSTRAINT "governance_sources_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "governance_events_owner" ON "governance_events" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "governance_revision_commit" ON "governance_revisions" USING btree ("source_id","generation","commit_sha");--> statement-breakpoint
CREATE UNIQUE INDEX "governance_source_owner" ON "governance_sources" USING btree ("owner_id");