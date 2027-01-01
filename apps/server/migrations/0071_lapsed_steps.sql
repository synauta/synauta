ALTER TABLE "step_approvals" DROP CONSTRAINT "step_approval_status";--> statement-breakpoint
ALTER TABLE "step_approvals" ADD COLUMN "refused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "step_approvals" ADD CONSTRAINT "step_approval_status" CHECK ("step_approvals"."status" IN ('pending','selected','lapsed','expired','cancelled'));