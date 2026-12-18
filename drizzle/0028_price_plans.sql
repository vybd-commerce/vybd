CREATE TABLE "price_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"variant_id" uuid,
	"prices" jsonb NOT NULL,
	"costs" jsonb NOT NULL,
	"uses_brand_costs" boolean DEFAULT false NOT NULL,
	"note" text,
	"saved_by" "actor_kind" DEFAULT 'agent' NOT NULL,
	"shared_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "price_plans" ADD CONSTRAINT "price_plans_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_plans" ADD CONSTRAINT "price_plans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_plans" ADD CONSTRAINT "price_plans_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_plans_owner_idx" ON "price_plans" USING btree ("brand_id","user_id","updated_at");--> statement-breakpoint
ALTER TABLE price_plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE price_plans FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON price_plans FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
-- Private until shared: the team reads a shared plan; only its author writes to it, the owner included.
CREATE POLICY own_or_shared_plan ON price_plans AS RESTRICTIVE FOR SELECT USING (user_id = app_user_id() OR shared_at IS NOT NULL);
--> statement-breakpoint
CREATE POLICY own_plan_insert ON price_plans AS RESTRICTIVE FOR INSERT WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
-- A plan on the brand's restricted costs can't become shared, whatever the app does.
CREATE POLICY own_plan_update ON price_plans AS RESTRICTIVE FOR UPDATE USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id() AND NOT (uses_brand_costs AND shared_at IS NOT NULL));
--> statement-breakpoint
CREATE POLICY own_plan_delete ON price_plans AS RESTRICTIVE FOR DELETE USING (user_id = app_user_id());
--> statement-breakpoint
CREATE FUNCTION sweep_price_plans(now_at timestamp, keep_days integer)
RETURNS TABLE (brand_id uuid, removed bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH gone AS (
    DELETE FROM price_plans p
    WHERE p.shared_at IS NULL AND p.updated_at < now_at - make_interval(days => keep_days)
    RETURNING p.brand_id
  ), counts AS (
    SELECT g.brand_id, count(*) AS removed FROM gone g GROUP BY g.brand_id
  ), audited AS (
    INSERT INTO audit_events (brand_id, actor_kind, actor_id, event, refs)
    SELECT k.brand_id, 'system', 'price-plans-sweep', 'pricing.plans.swept', jsonb_build_object('count', k.removed)
    FROM counts k
    RETURNING 1
  )
  SELECT k.brand_id, k.removed FROM counts k;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sweep_price_plans(timestamp, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sweep_price_plans(timestamp, integer) TO app_rls;
--> statement-breakpoint
CREATE POLICY price_plans_sweep_read ON price_plans FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY price_plans_sweep_delete ON price_plans FOR DELETE TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY price_plans_sweep_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'pricing.plans.swept');
