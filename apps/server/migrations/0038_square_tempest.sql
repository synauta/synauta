ALTER TABLE "device_requests" ADD COLUMN "runner_id" uuid;--> statement-breakpoint
ALTER TABLE "device_requests" ADD COLUMN "registrations" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "device_requests" ADD CONSTRAINT "device_requests_runner_id_runners_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;