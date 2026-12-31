CREATE TABLE "authorization_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"room_id" uuid NOT NULL,
	"work_item_id" uuid,
	"row" text NOT NULL,
	"target" text NOT NULL,
	"version" text,
	"allowed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "authorization_exceptions_row" CHECK ("authorization_exceptions"."row" IN ('own_work','run','accept','share','change_plan','architecture','dependency','spend','release','publish','delete'))
);
--> statement-breakpoint
ALTER TABLE "work_plans" DROP CONSTRAINT "work_plans_autonomy";--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "authorization_level" text DEFAULT 'balanced' NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "authorization_rows" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "authorization_exceptions" ADD CONSTRAINT "authorization_exceptions_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "authorization_exceptions" ADD CONSTRAINT "authorization_exceptions_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "authorization_exceptions_room" ON "authorization_exceptions" USING btree ("room_id");--> statement-breakpoint
-- C1: translate what each room allows today. A row is automatic only if every use of it is automatic today; otherwise it asks.
-- The rows below are the differences from Careful. Exceptions are read from the old settings before these are changed.
INSERT INTO "authorization_exceptions" ("room_id","row","target","allowed_by")
	SELECT r."id", 'own_work', 'git:' || a || ':' || (g->>'repository') || ':' || (g->>'base'), 'Upgrade from standing approvals'
	FROM "rooms" r, jsonb_array_elements(r."standing_grants") g, jsonb_array_elements_text(g->'actions') a
	WHERE r."delegation"->>'enabled' = 'true' AND a <> 'integrate';--> statement-breakpoint
-- Plans that asked only at milestones accept reviewed work, and a maker's plan for its item, without the owner. Single items and later plans in the room do not.
INSERT INTO "authorization_exceptions" ("room_id","row","target","allowed_by")
	SELECT p."room_id", v."row", v."kind" || p."id", 'Upgrade from the plan’s setting'
	FROM "work_plans" p JOIN "rooms" r ON r."id" = p."room_id", (VALUES ('accept','plan:'), ('share','plan:'), ('own_work','approach:')) v("row","kind")
	WHERE r."delegation"->>'enabled' IS DISTINCT FROM 'true' AND p."state" NOT IN ('completed','stopped')
		AND NOT EXISTS (SELECT 1 FROM "work_plans" o WHERE o."room_id" = p."room_id" AND o."state" NOT IN ('completed','stopped') AND o."autonomy" <> 'milestones');--> statement-breakpoint
UPDATE "rooms" r SET "authorization_level" = 'careful', "authorization_rows" = '{"own_work":"ask","delete":"ask"}'::jsonb
	|| CASE WHEN r."delegation"->>'enabled' = 'true' AND coalesce(r."delegation"->>'extendLimits','true') = 'true' AND coalesce(r."delegation"->>'retryFailure','true') = 'true'
		AND coalesce(r."delegation"->>'repeatFinding','true') = 'true'
		AND NOT EXISTS (SELECT 1 FROM "work_plans" p WHERE p."room_id" = r."id" AND p."lead_id" IS NOT NULL AND p."state" NOT IN ('completed','stopped')) THEN '{}'::jsonb ELSE '{"run":"ask"}'::jsonb END
	|| CASE WHEN r."delegation"->>'enabled' = 'true' AND coalesce(r."delegation"->>'acceptReview','true') = 'true' AND coalesce(r."delegation"->>'optionalChecks','true') = 'true'
		THEN '{"accept":"automatic"}'::jsonb ELSE '{}'::jsonb END
	|| CASE WHEN r."delegation"->>'enabled' = 'true' AND coalesce(r."delegation"->>'integrate','true') = 'true' THEN '{"share":"automatic"}'::jsonb ELSE '{}'::jsonb END,
	-- The timer does not run today where delegation is on, or for a plan that asks at every step.
	"decide_after_minutes" = CASE WHEN r."delegation"->>'enabled' = 'true' OR EXISTS (SELECT 1 FROM "work_plans" p
		WHERE p."room_id" = r."id" AND p."autonomy" <> 'milestones' AND p."state" NOT IN ('completed','stopped')) THEN NULL ELSE r."decide_after_minutes" END;--> statement-breakpoint
UPDATE "work_events" SET "type" = 'automatic', "detail" = "detail" - 'rule' - 'readOnly' - 'events' || jsonb_build_object('what', CASE WHEN "type" = 'delegation_undone' THEN 'undone' ELSE
	CASE "detail"->>'rule' WHEN 'acceptReview' THEN 'accepted' WHEN 'extendLimits' THEN 'extended' WHEN 'retryFailure' THEN 'retried' WHEN 'repeatFinding' THEN 'finding_returned'
		WHEN 'scopedSplit' THEN 'split' WHEN 'optionalChecks' THEN 'checks_exempted' WHEN 'integrate' THEN 'finish_started' WHEN 'timedDefault' THEN 'default_taken' ELSE 'other' END END)
	WHERE "type" IN ('delegated','delegation_undone');--> statement-breakpoint
UPDATE "work_plan_events" SET "detail" = "detail" - 'autonomy' WHERE "detail" ? 'autonomy';--> statement-breakpoint
ALTER TABLE "rooms" DROP COLUMN "standing_grants";--> statement-breakpoint
ALTER TABLE "rooms" DROP COLUMN "delegation";--> statement-breakpoint
ALTER TABLE "work_plans" DROP COLUMN "autonomy";--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_authorization_level" CHECK ("rooms"."authorization_level" IN ('careful','balanced','hands_off'));
