ALTER TABLE "runners" DROP CONSTRAINT "runner_status";--> statement-breakpoint
ALTER TABLE "agent_pairings" ADD COLUMN "replaces_runner_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_pairings" ADD CONSTRAINT "agent_pairings_replaces_runner_id_runners_id_fk" FOREIGN KEY ("replaces_runner_id") REFERENCES "public"."runners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runner_status" CHECK ("runners"."status" IN ('active','revoked','removed'));