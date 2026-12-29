CREATE TABLE "lanes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"owner_id" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "lane_id" uuid;--> statement-breakpoint
ALTER TABLE "lanes" ADD CONSTRAINT "lanes_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lanes" ADD CONSTRAINT "lanes_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lanes_brand_key_idx" ON "lanes" USING btree ("brand_id","key");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_lane_id_lanes_id_fk" FOREIGN KEY ("lane_id") REFERENCES "public"."lanes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tasks_lane_idx" ON "tasks" USING btree ("brand_id","lane_id","status");--> statement-breakpoint
-- Every existing brand gets the default lanes (keep in sync with DEFAULT_LANES in src/lib/contracts). FORCE is lifted
-- on brands for the read, so a migration role that owns the tables but isn't a superuser still sees every brand.
ALTER TABLE brands NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO lanes (brand_id, key, title, position)
SELECT b.id, d.key, d.title, d.position
FROM brands b
CROSS JOIN (VALUES ('positioning', 'Positioning', 0), ('research', 'Research', 1), ('product', 'Product', 2), ('sourcing', 'Sourcing', 3)) AS d(key, title, position)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE brands FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE lanes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE lanes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON lanes FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
CREATE FUNCTION app_is_brand_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM members WHERE brand_id = app_brand_id() AND user_id = app_user_id() AND role IN ('owner', 'admin'))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_is_brand_admin() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_is_brand_admin() TO app_rls;
--> statement-breakpoint
-- A member claims an unowned lane for themselves, or gives back their own; an owner or admin can free anyone's.
CREATE POLICY lane_claim ON lanes AS RESTRICTIVE FOR UPDATE
  USING (owner_id IS NULL OR owner_id = app_user_id() OR app_is_brand_admin())
  WITH CHECK (owner_id IS NULL OR owner_id = app_user_id());
--> statement-breakpoint
CREATE POLICY lane_add ON lanes AS RESTRICTIVE FOR INSERT WITH CHECK (app_is_brand_admin());
--> statement-breakpoint
CREATE POLICY lane_remove ON lanes AS RESTRICTIVE FOR DELETE USING (app_is_brand_admin());
--> statement-breakpoint
-- How many tasks each lane has open and done, across the whole team. Tasks are private to the people on them
-- (0021), so the team sees only these counts, never titles or notes.
CREATE FUNCTION lane_task_counts() RETURNS TABLE (lane_id uuid, open integer, done integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.lane_id, count(*) FILTER (WHERE t.status = 'open')::int, count(*) FILTER (WHERE t.status = 'done')::int
  FROM tasks t
  WHERE t.brand_id = app_brand_id() AND t.lane_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM members m WHERE m.brand_id = app_brand_id() AND m.user_id = app_user_id())
  GROUP BY t.lane_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lane_task_counts() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lane_task_counts() TO app_rls;
