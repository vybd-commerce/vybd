CREATE TABLE "belief_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"belief_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"kind" "belief_kind" NOT NULL,
	"text" text NOT NULL,
	"check" jsonb,
	"active" boolean NOT NULL,
	"author_id" text,
	"action_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "beliefs" ADD COLUMN "updated_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "belief_versions" ADD CONSTRAINT "belief_versions_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "belief_versions" ADD CONSTRAINT "belief_versions_belief_id_beliefs_id_fk" FOREIGN KEY ("belief_id") REFERENCES "public"."beliefs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "belief_versions" ADD CONSTRAINT "belief_versions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "belief_versions_belief_version_idx" ON "belief_versions" USING btree ("belief_id","version");--> statement-breakpoint
-- Existing beliefs get their current state as their first recorded version.
UPDATE beliefs SET updated_at = created_at;
--> statement-breakpoint
INSERT INTO belief_versions (brand_id, belief_id, version, kind, text, "check", active, author_id, created_at)
SELECT brand_id, id, version, kind, text, "check", active, created_by, created_at FROM beliefs;
--> statement-breakpoint
-- Row-level security (same policy as every brand table, see 0001_rls.sql).
ALTER TABLE belief_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE belief_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON belief_versions FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
