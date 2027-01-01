ALTER TABLE "participant_templates" DROP CONSTRAINT "template_adapter_kind";--> statement-breakpoint
ALTER TABLE "participant_templates" ADD CONSTRAINT "template_adapter_kind" CHECK (("participant_templates"."kind" = 'model' AND "participant_templates"."adapter" = 'openai-compatible') OR ("participant_templates"."kind" = 'agent' AND "participant_templates"."adapter" IN ('claude-agent','codex','external-agent') AND "participant_templates"."execution_target" <> 'server'));
--> statement-breakpoint
UPDATE participant_templates SET enabled=false WHERE adapter <> 'external-agent';
--> statement-breakpoint
UPDATE room_participants SET enabled=false WHERE template_id IN (SELECT id FROM participant_templates WHERE adapter <> 'external-agent');
--> statement-breakpoint
UPDATE runs SET status='cancelled',cancel_requested=true,error_code='integration_retired',finished_at=now(),lease_expires_at=NULL,reserved_cost_usd=NULL
WHERE status IN ('queued','running') AND participant_id IN (SELECT p.id FROM room_participants p JOIN participant_templates t ON t.id=p.template_id WHERE t.adapter <> 'external-agent');
--> statement-breakpoint
UPDATE runs SET chain_state=chain_state || '{"status":"stopped","reason":"integration_retired","pending":[]}'::jsonb WHERE chain_state IS NOT NULL AND chain_state->>'status' IN ('active','paused') AND chain_id IN (SELECT r.chain_id FROM runs r JOIN room_participants p ON p.id=r.participant_id JOIN participant_templates t ON t.id=p.template_id WHERE t.adapter <> 'external-agent');
--> statement-breakpoint
UPDATE runners SET status='revoked',previous_hash=NULL,previous_until=NULL WHERE EXISTS (SELECT 1 FROM participant_templates t WHERE t.execution_target='runner:'||runners.id::text AND t.adapter <> 'external-agent');
--> statement-breakpoint
DELETE FROM push_deliveries;
--> statement-breakpoint
DELETE FROM push_subscriptions;
