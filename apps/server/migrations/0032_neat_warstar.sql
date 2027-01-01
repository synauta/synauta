CREATE TABLE "contitext_links" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"api_url" text NOT NULL,
	"account" text NOT NULL,
	"token" text NOT NULL,
	"default_project" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"issuer" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"client_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "contitext_project" text;--> statement-breakpoint
ALTER TABLE "contitext_links" ADD CONSTRAINT "contitext_links_owner_id_owners_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."owners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_clients_issuer_redirect" ON "oauth_clients" USING btree ("issuer","redirect_uri");