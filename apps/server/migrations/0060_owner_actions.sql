ALTER TABLE "device_requests" ADD COLUMN "approval_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "work_turns" ADD COLUMN "issue_sign_in" text;