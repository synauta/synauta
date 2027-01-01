CREATE TABLE "access_token_rooms" (
	"token_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_token_rooms_token_id_room_id_pk" PRIMARY KEY("token_id","room_id")
);
--> statement-breakpoint
CREATE TABLE "work_plan_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"type" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"assistant" jsonb,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "access_tokens" DROP CONSTRAINT "access_tokens_scope";--> statement-breakpoint
ALTER TABLE "access_tokens" ADD COLUMN "start_plans" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "access_tokens" ADD COLUMN "accept_work" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "assistant" jsonb;--> statement-breakpoint
ALTER TABLE "login_requests" ADD COLUMN "scope" text DEFAULT 'manage' NOT NULL;--> statement-breakpoint
ALTER TABLE "login_requests" ADD COLUMN "room_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "login_requests" ADD COLUMN "start_plans" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "login_requests" ADD COLUMN "accept_work" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "assistant" jsonb;--> statement-breakpoint
ALTER TABLE "run_guidance" ADD COLUMN "assistant" jsonb;--> statement-breakpoint
ALTER TABLE "work_events" ADD COLUMN "assistant" jsonb;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "assistant" jsonb;--> statement-breakpoint
ALTER TABLE "work_plan_items" ADD COLUMN "assistant" jsonb;--> statement-breakpoint
ALTER TABLE "work_plans" ADD COLUMN "assistant" jsonb;--> statement-breakpoint
ALTER TABLE "access_token_rooms" ADD CONSTRAINT "access_token_rooms_token_id_access_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."access_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_token_rooms" ADD CONSTRAINT "access_token_rooms_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_plan_events" ADD CONSTRAINT "work_plan_events_plan_id_work_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."work_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_plan_events_plan" ON "work_plan_events" USING btree ("plan_id");--> statement-breakpoint
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_permissions" CHECK ("access_tokens"."scope" = 'assistant' OR NOT ("access_tokens"."start_plans" OR "access_tokens"."accept_work"));--> statement-breakpoint
ALTER TABLE "access_tokens" ADD CONSTRAINT "access_tokens_scope" CHECK ("access_tokens"."scope" IN ('manage','assistant'));--> statement-breakpoint
ALTER TABLE "login_requests" ADD CONSTRAINT "login_requests_scope" CHECK ("login_requests"."scope" IN ('manage','assistant'));