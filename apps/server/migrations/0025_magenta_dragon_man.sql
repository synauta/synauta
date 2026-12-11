CREATE TABLE "decision_exports" (
	"decision_id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"markdown" text NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"last_error" text,
	"destination" text,
	"fence" uuid,
	"reserved_until" timestamp with time zone,
	CONSTRAINT "decision_export_status" CHECK ("decision_exports"."status" IN ('ready','sending','sent','failed'))
);
--> statement-breakpoint
CREATE TABLE "decision_proposal_checks" (
	"decision_id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"evidence" jsonb,
	"error" text,
	"fence" uuid,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "governance_revisions" ADD COLUMN "source_config" jsonb;--> statement-breakpoint
ALTER TABLE "decision_exports" ADD CONSTRAINT "decision_exports_decision_id_governance_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."governance_decisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_exports" ADD CONSTRAINT "decision_exports_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_proposal_checks" ADD CONSTRAINT "decision_proposal_checks_decision_id_governance_decisions_id_fk" FOREIGN KEY ("decision_id") REFERENCES "public"."governance_decisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_proposal_checks" ADD CONSTRAINT "decision_proposal_checks_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;