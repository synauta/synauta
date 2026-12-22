-- Setup codes are removed: pairings that were never approved can no longer be claimed.
DELETE FROM "agent_pairings" WHERE "status" <> 'approved';--> statement-breakpoint
ALTER TABLE "agent_pairings" DROP CONSTRAINT "agent_pairings_code_hash_unique";--> statement-breakpoint
ALTER TABLE "agent_pairings" DROP CONSTRAINT "agent_pairings_code_hash";--> statement-breakpoint
ALTER TABLE "agent_pairings" DROP CONSTRAINT "agent_pairings_room_id_rooms_id_fk";
--> statement-breakpoint
ALTER TABLE "device_requests" ADD COLUMN "previous_agent" uuid;--> statement-breakpoint
ALTER TABLE "agent_pairings" DROP COLUMN "room_id";--> statement-breakpoint
ALTER TABLE "agent_pairings" DROP COLUMN "code_hash";