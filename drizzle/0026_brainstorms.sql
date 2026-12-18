CREATE TABLE "brainstorms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"topic" text NOT NULL,
	"shared_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ideas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"brainstorm_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"text" text NOT NULL,
	"why" text,
	"price_cents" integer,
	"scores" jsonb,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"shortlisted" boolean DEFAULT false NOT NULL,
	"saved_by" "actor_kind" DEFAULT 'agent' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "brainstorms" ADD CONSTRAINT "brainstorms_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brainstorms" ADD CONSTRAINT "brainstorms_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_brainstorm_id_brainstorms_id_fk" FOREIGN KEY ("brainstorm_id") REFERENCES "public"."brainstorms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ideas" ADD CONSTRAINT "ideas_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "brainstorms_owner_idx" ON "brainstorms" USING btree ("brand_id","user_id","updated_at");--> statement-breakpoint
CREATE INDEX "ideas_brainstorm_idx" ON "ideas" USING btree ("brainstorm_id");--> statement-breakpoint
CREATE INDEX "ideas_owner_idx" ON "ideas" USING btree ("brand_id","user_id");--> statement-breakpoint
ALTER TABLE brainstorms ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE brainstorms FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON brainstorms FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
-- Private until shared: the team reads a shared brainstorm; only its author writes to it, the owner included.
CREATE POLICY own_or_shared_brainstorm ON brainstorms AS RESTRICTIVE FOR SELECT USING (user_id = app_user_id() OR shared_at IS NOT NULL);
--> statement-breakpoint
CREATE POLICY own_brainstorm_insert ON brainstorms AS RESTRICTIVE FOR INSERT WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY own_brainstorm_update ON brainstorms AS RESTRICTIVE FOR UPDATE USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY own_brainstorm_delete ON brainstorms AS RESTRICTIVE FOR DELETE USING (user_id = app_user_id());
--> statement-breakpoint
ALTER TABLE ideas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ideas FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON ideas FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
CREATE POLICY own_or_shared_idea ON ideas AS RESTRICTIVE FOR SELECT
  USING (user_id = app_user_id() OR EXISTS (SELECT 1 FROM brainstorms b WHERE b.id = ideas.brainstorm_id AND b.shared_at IS NOT NULL));
--> statement-breakpoint
CREATE POLICY own_idea_insert ON ideas AS RESTRICTIVE FOR INSERT WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY own_idea_update ON ideas AS RESTRICTIVE FOR UPDATE USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY own_idea_delete ON ideas AS RESTRICTIVE FOR DELETE USING (user_id = app_user_id());
--> statement-breakpoint
-- The worker's clean-up: ideas nobody shortlisted, in brainstorms never shared, go after keep_days; so do brainstorms
-- left empty. Counts are audited per brand, never the ideas themselves.
CREATE FUNCTION sweep_ideas(now_at timestamp, keep_days integer)
RETURNS TABLE (brand_id uuid, removed bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH gone AS (
    DELETE FROM ideas i
    USING brainstorms b
    WHERE b.id = i.brainstorm_id
      AND b.shared_at IS NULL
      AND NOT i.shortlisted
      AND i.created_at < now_at - make_interval(days => keep_days)
    RETURNING i.brand_id, i.brainstorm_id
  ), empty AS (
    DELETE FROM brainstorms b
    WHERE b.shared_at IS NULL
      AND b.created_at < now_at - make_interval(days => keep_days)
      AND NOT EXISTS (SELECT 1 FROM ideas i WHERE i.brainstorm_id = b.id AND (i.shortlisted OR i.created_at >= now_at - make_interval(days => keep_days)))
    RETURNING b.brand_id
  ), counts AS (
    SELECT g.brand_id, count(*) AS removed FROM gone g GROUP BY g.brand_id
  ), audited AS (
    INSERT INTO audit_events (brand_id, actor_kind, actor_id, event, refs)
    SELECT k.brand_id, 'system', 'ideas-sweep', 'brainstorm.ideas.swept', jsonb_build_object('count', k.removed)
    FROM counts k
    RETURNING 1
  )
  SELECT k.brand_id, k.removed FROM counts k;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sweep_ideas(timestamp, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sweep_ideas(timestamp, integer) TO app_rls;
--> statement-breakpoint
CREATE POLICY ideas_sweep_read ON ideas FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY ideas_sweep_delete ON ideas FOR DELETE TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY brainstorms_sweep_read ON brainstorms FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY brainstorms_sweep_delete ON brainstorms FOR DELETE TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY ideas_sweep_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'brainstorm.ideas.swept');
