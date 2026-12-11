CREATE TABLE "workspace_governance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"active_revision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "governance_revisions" DROP CONSTRAINT "governance_revisions_source_id_governance_sources_id_fk";--> statement-breakpoint
ALTER TABLE "decision_proposal_checks" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "governance_sources" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "decision_proposal_checks" CASCADE;--> statement-breakpoint
DROP TABLE "governance_sources" CASCADE;--> statement-breakpoint
ALTER TABLE "decision_exports" DROP CONSTRAINT "decision_export_status";--> statement-breakpoint
ALTER TABLE "governance_revisions" DROP CONSTRAINT "governance_revision_sha";--> statement-breakpoint
DROP INDEX "governance_revision_commit";--> statement-breakpoint
ALTER TABLE "governance_revisions" ADD COLUMN "number" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "governance_revisions" ADD COLUMN "document" text NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_governance" ADD CONSTRAINT "workspace_governance_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_governance_owner" ON "workspace_governance" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "governance_revision_number" ON "governance_revisions" USING btree ("owner_id","number");--> statement-breakpoint
ALTER TABLE "decision_exports" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "decision_exports" DROP COLUMN "last_error";--> statement-breakpoint
ALTER TABLE "decision_exports" DROP COLUMN "destination";--> statement-breakpoint
ALTER TABLE "decision_exports" DROP COLUMN "fence";--> statement-breakpoint
ALTER TABLE "decision_exports" DROP COLUMN "reserved_until";--> statement-breakpoint
ALTER TABLE "governance_revisions" DROP COLUMN "source_id";--> statement-breakpoint
ALTER TABLE "governance_revisions" DROP COLUMN "generation";--> statement-breakpoint
ALTER TABLE "governance_revisions" DROP COLUMN "commit_sha";--> statement-breakpoint
ALTER TABLE "governance_revisions" DROP COLUMN "merged_by";--> statement-breakpoint
ALTER TABLE "governance_revisions" DROP COLUMN "pull_request";--> statement-breakpoint
ALTER TABLE "governance_revisions" DROP COLUMN "source_config";