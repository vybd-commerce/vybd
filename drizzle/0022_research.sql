CREATE TABLE "competitor_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"competitor_id" uuid NOT NULL,
	"field" text NOT NULL,
	"claim" text NOT NULL,
	"source_url" text NOT NULL,
	"quote" text NOT NULL,
	"source_date" date,
	"checked_at" timestamp NOT NULL,
	"sources" integer DEFAULT 1 NOT NULL,
	"added_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"field" text NOT NULL,
	"claim" text NOT NULL,
	"source_url" text,
	"quote" text,
	"source_date" date,
	"question" text,
	"saved_by" "actor_kind" DEFAULT 'person' NOT NULL,
	"check" jsonb,
	"checked_at" timestamp,
	"fact_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "competitor_facts" ADD CONSTRAINT "competitor_facts_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitor_facts" ADD CONSTRAINT "competitor_facts_competitor_id_competitors_id_fk" FOREIGN KEY ("competitor_id") REFERENCES "public"."competitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitor_facts" ADD CONSTRAINT "competitor_facts_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitors" ADD CONSTRAINT "competitors_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitors" ADD CONSTRAINT "competitors_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_claims" ADD CONSTRAINT "research_claims_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_claims" ADD CONSTRAINT "research_claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "competitor_facts_competitor_idx" ON "competitor_facts" USING btree ("competitor_id","field");--> statement-breakpoint
CREATE UNIQUE INDEX "competitors_brand_name_idx" ON "competitors" USING btree ("brand_id",lower("name"));--> statement-breakpoint
CREATE INDEX "research_claims_owner_idx" ON "research_claims" USING btree ("brand_id","user_id","kind","created_at");--> statement-breakpoint
-- Research claims: private to the person who saved them, like memories (0021). Not even the owner reads them; a
-- claim reaches the brand only through propose_to_brain, which the owner approves.
ALTER TABLE research_claims ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE research_claims FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON research_claims FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
CREATE POLICY own_research ON research_claims AS RESTRICTIVE FOR ALL USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
ALTER TABLE competitors ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE competitors FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON competitors FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
ALTER TABLE competitor_facts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE competitor_facts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON competitor_facts FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
