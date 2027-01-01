ALTER TABLE "rooms" DROP CONSTRAINT "rooms_human_only";--> statement-breakpoint
ALTER TABLE "participant_templates" ADD COLUMN "estimated_run_cost_usd" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "paused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "chain_state" jsonb;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "cancel_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "reserved_cost_usd" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_mode" CHECK ("rooms"."mode" IN ('human_only','collaborative'));