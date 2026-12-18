CREATE TABLE "personas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"summary" text NOT NULL,
	"situation" text,
	"goals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"frustrations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"buys_where" text,
	"pays" text,
	"quotes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"saved_by" "actor_kind" DEFAULT 'agent' NOT NULL,
	"shared_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "personas" ADD CONSTRAINT "personas_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personas" ADD CONSTRAINT "personas_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "personas_owner_idx" ON "personas" USING btree ("brand_id","user_id","updated_at");
--> statement-breakpoint
ALTER TABLE personas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE personas FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON personas FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
-- Private until shared: the team reads a shared persona; only its author writes to it, the owner included.
CREATE POLICY own_or_shared_persona ON personas AS RESTRICTIVE FOR SELECT USING (user_id = app_user_id() OR shared_at IS NOT NULL);
--> statement-breakpoint
CREATE POLICY own_persona_insert ON personas AS RESTRICTIVE FOR INSERT WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY own_persona_update ON personas AS RESTRICTIVE FOR UPDATE USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY own_persona_delete ON personas AS RESTRICTIVE FOR DELETE USING (user_id = app_user_id());
--> statement-breakpoint
-- The worker's clean-up: unshared personas untouched for keep_days. Counts are audited per brand, never the personas.
CREATE FUNCTION sweep_personas(now_at timestamp, keep_days integer)
RETURNS TABLE (brand_id uuid, removed bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH gone AS (
    DELETE FROM personas d
    WHERE d.shared_at IS NULL AND d.updated_at < now_at - make_interval(days => keep_days)
    RETURNING d.brand_id
  ), counts AS (
    SELECT g.brand_id, count(*) AS removed FROM gone g GROUP BY g.brand_id
  ), audited AS (
    INSERT INTO audit_events (brand_id, actor_kind, actor_id, event, refs)
    SELECT k.brand_id, 'system', 'personas-sweep', 'personas.swept', jsonb_build_object('count', k.removed)
    FROM counts k
    RETURNING 1
  )
  SELECT k.brand_id, k.removed FROM counts k;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sweep_personas(timestamp, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sweep_personas(timestamp, integer) TO app_rls;
--> statement-breakpoint
CREATE POLICY personas_sweep_read ON personas FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY personas_sweep_delete ON personas FOR DELETE TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY personas_sweep_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'personas.swept');
