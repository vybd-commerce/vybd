CREATE TABLE "research_reviewers" (
	"brand_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"added_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "research_reviewers_brand_id_user_id_pk" PRIMARY KEY("brand_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "research_reviewers" ADD CONSTRAINT "research_reviewers_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_reviewers" ADD CONSTRAINT "research_reviewers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_reviewers" ADD CONSTRAINT "research_reviewers_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE research_reviewers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE research_reviewers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON research_reviewers FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
