-- C5: the experimental lead's powers end. Work that waited for it goes on or goes to the owner.
-- An item parked for the lead goes to the owner, as a round limit does without a lead.
UPDATE "work_items" SET "state"='waiting_for_you', "decision_id"=gen_random_uuid(), "updated_at"=now(),
  "pending"=jsonb_build_object('kind','limit','detail','The round limit is reached. Extend the limits to continue or stop the work.')
  WHERE "state"='waiting_for_agent' AND "pending"->>'kind'='with_lead';--> statement-breakpoint
-- A running plan whose only work was an open turn of the experimental lead pauses for the owner, so it never waits unseen.
UPDATE "work_plans" p SET "state"='paused', "paused_at"=now(), "pauses"=p."pauses"+1, "decision_id"=gen_random_uuid(),
  "pending"='The plan''s lead was upgraded. Resume the plan to continue.', "briefing"=jsonb_build_object('reason','plan_paused','source','system','language','en','createdAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'done','The plan''s lead no longer holds the plan, so its open turn ended and the plan waits for you.','problems','What the lead was doing in that turn was not finished.',
  'decision','Resume the plan to continue, or stop it.','next','When you resume, the next selected items start.')
  WHERE p."state"='running' AND EXISTS (SELECT 1 FROM "work_items" i WHERE i."playbook"='lead' AND (i."references"->'lead'->>'planId')::uuid=p."id"
    AND i."state" IN ('queued','working','waiting_for_agent','finishing','waiting_for_you','ready_for_you'));--> statement-breakpoint
-- An open turn of the experimental lead ends; its plan does not wait for it, and no agent takes it up again.
UPDATE "runs" SET "status"='cancelled', "error_code"='lead_upgraded' WHERE "status"='queued' AND "chain_id" IN (SELECT a."chain_id" FROM "task_attempts" a JOIN "work_turns" w ON w."task_id"=a."task_id" JOIN "work_items" i ON i."id"=w."work_item_id" WHERE w."state"='open' AND i."playbook"='lead');--> statement-breakpoint
UPDATE "runs" SET "cancel_requested"=true, "error_code"=COALESCE("error_code",'lead_upgraded') WHERE "status"='running' AND "chain_id" IN (SELECT a."chain_id" FROM "task_attempts" a JOIN "work_turns" w ON w."task_id"=a."task_id" JOIN "work_items" i ON i."id"=w."work_item_id" WHERE w."state"='open' AND i."playbook"='lead');--> statement-breakpoint
UPDATE "tasks" SET "state"='cancelled', "reason"='lead_upgraded', "active"=false, "updated_at"=now() WHERE "active" AND "id" IN (SELECT w."task_id" FROM "work_turns" w JOIN "work_items" i ON i."id"=w."work_item_id" WHERE w."state"='open' AND i."playbook"='lead');--> statement-breakpoint
UPDATE "work_turns" SET "state"='cancelled', "reason"='lead_upgraded', "finished_at"=now()
  WHERE "state"='open' AND "work_item_id" IN (SELECT "id" FROM "work_items" WHERE "playbook"='lead' AND "state" IN ('queued','working','waiting_for_agent','finishing','waiting_for_you','ready_for_you'));--> statement-breakpoint
UPDATE "work_items" SET "state"='stopped', "stage"=NULL, "pending"=NULL, "next_turn"=NULL, "updated_at"=now()
  WHERE "playbook"='lead' AND "state" IN ('queued','working','waiting_for_agent','finishing','waiting_for_you','ready_for_you');--> statement-breakpoint
-- A plan paused for the lead's question, or because the lead could not start, waits for the owner to resume it.
UPDATE "work_plans" SET "decision_id"=gen_random_uuid(), "briefing"=jsonb_build_object('reason','plan_paused','source','system','language','en','createdAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'done','The plan''s lead no longer asks or holds the plan, so the plan waits for you.','problems','The lead''s earlier question is not asked again.',
  'decision','Resume the plan to continue, or stop it.','next','When you resume, the next selected items start.')
  WHERE "briefing"->>'reason' IN ('plan_lead_ask','plan_lead_cannot_start');--> statement-breakpoint
UPDATE "work_plans" SET "references"="references" - 'leadDone' - 'settled' - 'answer' WHERE "references" ?| array['leadDone','settled','answer'];--> statement-breakpoint
ALTER TABLE "work_plans" DROP COLUMN "integration";--> statement-breakpoint
ALTER TABLE "work_plans" DROP COLUMN "lead_ask";
