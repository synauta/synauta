ALTER TABLE "runs" ADD COLUMN "failure_report" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "failure_reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_failure_report_size" CHECK ("runs"."failure_report" IS NULL OR octet_length("runs"."failure_report"::text) <= 1024);