CREATE TABLE "room_codes" (
	"owner_id" uuid NOT NULL,
	"code" text NOT NULL,
	"room_id" uuid NOT NULL,
	CONSTRAINT "room_codes_owner_id_code_pk" PRIMARY KEY("owner_id","code"),
	CONSTRAINT "room_codes_code" CHECK ("room_codes"."code" ~ '^[A-Z][A-Z0-9]{1,4}$')
);
--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "code" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "next_ref" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "next_plan_ref" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "ref" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "questions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "ref" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "ref" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "room_codes" ADD CONSTRAINT "room_codes_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_codes" ADD CONSTRAINT "room_codes_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- A code suggested from the room's name: "Trade fair 2" gives TF2, "Website" gives WEB. Unique for the owner.
CREATE FUNCTION suggest_room_code(owner uuid, title text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE words text[]; base text := ''; word text; candidate text; n integer := 1;
BEGIN
  words := array_remove(regexp_split_to_array(upper(title), '[^A-Z0-9]+'), '');
  IF cardinality(words) = 1 AND words[1] ~ '^[A-Z]' THEN base := left(words[1], 3);
  ELSE FOREACH word IN ARRAY words LOOP
    base := base || CASE WHEN word ~ '^[0-9]' THEN word ELSE left(word, 1) END;
  END LOOP; END IF;
  IF base !~ '^[A-Z]' THEN base := 'R' || base; END IF;
  base := left(base, 5);
  IF length(base) < 2 THEN base := base || '1'; END IF;
  candidate := base;
  WHILE EXISTS (SELECT 1 FROM room_codes c WHERE c.owner_id = owner AND c.code = candidate) LOOP
    n := n + 1; candidate := left(base, 5 - length(n::text)) || n;
  END LOOP;
  RETURN candidate;
END $$;
--> statement-breakpoint
CREATE FUNCTION give_room_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code = '' THEN
    -- Two rooms made at once must not get the same suggestion.
    PERFORM pg_advisory_xact_lock(hashtextextended('room_codes:' || NEW.owner_id, 0));
    NEW.code := suggest_room_code(NEW.owner_id, NEW.title);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION keep_room_code() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE holder uuid;
BEGIN
  INSERT INTO room_codes(owner_id, code, room_id) VALUES (NEW.owner_id, NEW.code, NEW.id) ON CONFLICT DO NOTHING;
  SELECT room_id INTO holder FROM room_codes WHERE owner_id = NEW.owner_id AND code = NEW.code;
  IF holder <> NEW.id THEN RAISE unique_violation USING CONSTRAINT = 'room_codes_owner_id_code_pk'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- The next number of the room. A number is given once: removing or stopping an item does not free it.
CREATE FUNCTION give_work_ref() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE room uuid;
BEGIN
  IF NEW.ref <> '' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'work_plans' THEN
    UPDATE rooms SET next_plan_ref = next_plan_ref + 1 WHERE id = NEW.room_id RETURNING 'P' || (next_plan_ref - 1) INTO NEW.ref;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'work_plan_items' THEN SELECT room_id INTO room FROM work_plans WHERE id = NEW.plan_id; ELSE room := NEW.room_id; END IF;
  UPDATE rooms SET next_ref = next_ref + 1 WHERE id = room RETURNING (next_ref - 1)::text INTO NEW.ref;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION work_code(room uuid, ref text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT code || '-' || ref FROM rooms WHERE id = room $$;
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, owner_id, title FROM rooms ORDER BY created_at, id LOOP
    UPDATE rooms SET code = suggest_room_code(r.owner_id, r.title) WHERE id = r.id;
    INSERT INTO room_codes(owner_id, code, room_id) SELECT owner_id, code, id FROM rooms WHERE id = r.id;
  END LOOP;
END $$;
--> statement-breakpoint
UPDATE work_plans p SET ref = 'P' || n.n FROM (SELECT id, row_number() OVER (PARTITION BY room_id ORDER BY created_at, id) AS n FROM work_plans) n WHERE n.id = p.id;
--> statement-breakpoint
-- The items of the plan under way keep the numbers they show now. With several, the latest plan does.
UPDATE work_plan_items i SET ref = n.n::text FROM (
  SELECT pi.id, row_number() OVER (PARTITION BY pi.plan_id ORDER BY pi.position, pi.created_at, pi.id) AS n FROM work_plan_items pi
  JOIN (SELECT DISTINCT ON (room_id) id FROM work_plans WHERE state IN ('running','paused') ORDER BY room_id, created_at DESC, id) p ON p.id = pi.plan_id
) n WHERE n.id = i.id;
--> statement-breakpoint
-- Planning and lead turns belong to their plan and carry its code.
UPDATE work_items w SET ref = p.ref FROM work_plans p WHERE w.room_id = p.room_id AND w.playbook IN ('plan','lead')
  AND (p.planning_item_id = w.id OR p."references"->'planningItemIds' ? w.id::text OR p."references"->'leadItemIds' ? w.id::text OR w."references"->'lead'->>'planId' = p.id::text);
--> statement-breakpoint
-- All others get the next free numbers, oldest first: items of other plans, and work outside a plan.
WITH used AS (
  SELECT p.room_id, max(i.ref::integer) AS top FROM work_plan_items i JOIN work_plans p ON p.id = i.plan_id WHERE i.ref <> '' GROUP BY p.room_id
), rest AS (
  SELECT i.id, p.room_id, i.created_at, i.position FROM work_plan_items i JOIN work_plans p ON p.id = i.plan_id WHERE i.ref = ''
  UNION ALL SELECT w.id, w.room_id, w.created_at, 0 FROM work_items w WHERE w.ref = '' AND NOT EXISTS (SELECT 1 FROM work_plan_items i WHERE i.work_item_id = w.id)
), numbered AS (
  SELECT rest.id, (coalesce(used.top, 0) + row_number() OVER (PARTITION BY rest.room_id ORDER BY rest.created_at, rest.position, rest.id))::text AS ref FROM rest LEFT JOIN used USING (room_id)
), planned AS (UPDATE work_plan_items i SET ref = n.ref FROM numbered n WHERE n.id = i.id)
UPDATE work_items w SET ref = n.ref FROM numbered n WHERE n.id = w.id;
--> statement-breakpoint
UPDATE work_items w SET ref = i.ref FROM work_plan_items i WHERE i.work_item_id = w.id;
--> statement-breakpoint
UPDATE work_items SET questions = 1 WHERE state IN ('waiting_for_you','ready_for_you');
--> statement-breakpoint
UPDATE rooms r SET next_plan_ref = 1 + (SELECT count(*) FROM work_plans p WHERE p.room_id = r.id),
  next_ref = 1 + greatest((SELECT coalesce(max(w.ref::integer), 0) FROM work_items w WHERE w.room_id = r.id AND w.ref !~ '^P'),
    (SELECT coalesce(max(i.ref::integer), 0) FROM work_plan_items i JOIN work_plans p ON p.id = i.plan_id WHERE p.room_id = r.id));
--> statement-breakpoint
CREATE TRIGGER rooms_give_code BEFORE INSERT ON rooms FOR EACH ROW EXECUTE FUNCTION give_room_code();
--> statement-breakpoint
CREATE TRIGGER rooms_keep_code AFTER INSERT OR UPDATE OF code ON rooms FOR EACH ROW EXECUTE FUNCTION keep_room_code();
--> statement-breakpoint
CREATE TRIGGER work_plans_give_ref BEFORE INSERT ON work_plans FOR EACH ROW EXECUTE FUNCTION give_work_ref();
--> statement-breakpoint
CREATE TRIGGER work_plan_items_give_ref BEFORE INSERT ON work_plan_items FOR EACH ROW EXECUTE FUNCTION give_work_ref();
--> statement-breakpoint
CREATE TRIGGER work_items_give_ref BEFORE INSERT ON work_items FOR EACH ROW EXECUTE FUNCTION give_work_ref();
--> statement-breakpoint
CREATE INDEX "work_items_ref" ON "work_items" USING btree ("room_id","ref");--> statement-breakpoint
CREATE UNIQUE INDEX "work_plan_items_ref" ON "work_plan_items" USING btree ("plan_id","ref");--> statement-breakpoint
CREATE UNIQUE INDEX "work_plans_ref" ON "work_plans" USING btree ("room_id","ref");