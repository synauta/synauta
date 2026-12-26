ALTER TABLE "runs" ADD COLUMN "step_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "step_pause_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "step_wait_ms" numeric DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "step_approvals" ADD COLUMN "program_expires_at" timestamp with time zone;