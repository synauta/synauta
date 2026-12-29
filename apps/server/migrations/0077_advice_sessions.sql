ALTER TABLE "advisor_threads" ADD COLUMN "mode" text DEFAULT 'advice' NOT NULL;--> statement-breakpoint
ALTER TABLE "advisor_threads" ADD COLUMN "parallel" boolean DEFAULT false NOT NULL;