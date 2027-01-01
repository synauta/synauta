ALTER TABLE "access_tokens" ADD COLUMN "create_rooms" jsonb;--> statement-breakpoint
ALTER TABLE "login_requests" ADD COLUMN "create_rooms" jsonb;