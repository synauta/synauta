ALTER TABLE "runs" ADD COLUMN "work_report" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "work_reported_at" timestamp with time zone;