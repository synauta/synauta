DROP INDEX "schedule_occurrence_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_occurrence_unique" ON "schedule_occurrences" USING btree ("schedule_id","due_at");