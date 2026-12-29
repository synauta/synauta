CREATE TABLE "advice_holds" (
	"runner_id" uuid PRIMARY KEY NOT NULL,
	"until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "advice_sessions" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"runner_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"parallel" boolean NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "advisor_threads" ADD COLUMN "mode" text DEFAULT 'advice' NOT NULL;--> statement-breakpoint
CREATE INDEX "advice_sessions_live" ON "advice_sessions" USING btree ("runner_id") WHERE "advice_sessions"."ended_at" IS NULL;