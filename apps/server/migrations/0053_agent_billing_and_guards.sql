ALTER TABLE "participant_templates" ADD COLUMN "billing" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "participant_templates" ADD COLUMN "estimated_hourly_usd" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "billing" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "hourly_usd" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "limits" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "participant_templates" ADD CONSTRAINT "template_billing" CHECK ("participant_templates"."billing" IN ('subscription','metered','own_hardware','unknown'));--> statement-breakpoint
-- Agents with a cost estimate per run were priced as metered before billing modes existed.
UPDATE "participant_templates" SET "billing"='metered' WHERE "estimated_run_cost_usd" IS NOT NULL;--> statement-breakpoint
UPDATE "runs" q SET "billing"=t."billing" FROM "room_participants" p JOIN "participant_templates" t ON t."id"=p."template_id" WHERE p."id"=q."participant_id";
