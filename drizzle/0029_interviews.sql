CREATE TABLE "interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"who" text NOT NULL,
	"held_on" date,
	"notes" text,
	"quotes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"saved_by" "actor_kind" DEFAULT 'agent' NOT NULL,
	"shared_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interviews_owner_idx" ON "interviews" USING btree ("brand_id","user_id","updated_at");--> statement-breakpoint
ALTER TABLE interviews ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE interviews FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON interviews FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
-- Private until shared: the team reads a shared interview; only its author writes to it, the owner included.
CREATE POLICY own_or_shared_interview ON interviews AS RESTRICTIVE FOR SELECT USING (user_id = app_user_id() OR shared_at IS NOT NULL);
--> statement-breakpoint
CREATE POLICY own_interview_insert ON interviews AS RESTRICTIVE FOR INSERT WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY own_interview_update ON interviews AS RESTRICTIVE FOR UPDATE USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY own_interview_delete ON interviews AS RESTRICTIVE FOR DELETE USING (user_id = app_user_id());
--> statement-breakpoint
-- The worker's clean-up: unshared interviews untouched for keep_days. Counts are audited per brand, never the interviews.
CREATE FUNCTION sweep_interviews(now_at timestamp, keep_days integer)
RETURNS TABLE (brand_id uuid, removed bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH gone AS (
    DELETE FROM interviews d
    WHERE d.shared_at IS NULL AND d.updated_at < now_at - make_interval(days => keep_days)
    RETURNING d.brand_id
  ), counts AS (
    SELECT g.brand_id, count(*) AS removed FROM gone g GROUP BY g.brand_id
  ), audited AS (
    INSERT INTO audit_events (brand_id, actor_kind, actor_id, event, refs)
    SELECT k.brand_id, 'system', 'interviews-sweep', 'interviews.swept', jsonb_build_object('count', k.removed)
    FROM counts k
    RETURNING 1
  )
  SELECT k.brand_id, k.removed FROM counts k;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sweep_interviews(timestamp, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sweep_interviews(timestamp, integer) TO app_rls;
--> statement-breakpoint
CREATE POLICY interviews_sweep_read ON interviews FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY interviews_sweep_delete ON interviews FOR DELETE TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY interviews_sweep_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'interviews.swept');
