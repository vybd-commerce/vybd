CREATE TABLE "business_members" (
	"business_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" "member_role" DEFAULT 'member' NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "business_members_business_id_user_id_pk" PRIMARY KEY("business_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "businesses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"brain_space_id" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "businesses_brain_space_id_unique" UNIQUE("brain_space_id")
);
--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "business_id" uuid;--> statement-breakpoint
ALTER TABLE "business_members" ADD CONSTRAINT "business_members_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_members" ADD CONSTRAINT "business_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "business_members_user_idx" ON "business_members" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Every existing brand gets its own business, named after it, with the brand's team as the business's team.
-- Forced row-level security would hide the rows from a migration role that isn't a superuser: lift it for the backfill.
ALTER TABLE brands NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE members NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
DECLARE
  b record;
  biz uuid;
BEGIN
  FOR b IN SELECT id, name, created_by FROM brands WHERE business_id IS NULL ORDER BY created_at LOOP
    INSERT INTO businesses (name, created_by) VALUES (b.name, b.created_by) RETURNING id INTO biz;
    UPDATE brands SET business_id = biz WHERE id = b.id;
    INSERT INTO business_members (business_id, user_id, role, joined_at)
      SELECT biz, m.user_id, m.role, m.joined_at FROM members m WHERE m.brand_id = b.id;
  END LOOP;
END;
$$;
--> statement-breakpoint
ALTER TABLE brands FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "brands" ALTER COLUMN "business_id" SET NOT NULL;
--> statement-breakpoint
CREATE INDEX "brands_business_idx" ON "brands" USING btree ("business_id");
--> statement-breakpoint
-- The businesses the signed-in person belongs to. SECURITY DEFINER so the policies below can read business_members
-- without recursing into its own policy.
CREATE FUNCTION app_business_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT business_id FROM business_members WHERE user_id = app_user_id()
$$;
--> statement-breakpoint
CREATE FUNCTION app_business_admin_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT business_id FROM business_members WHERE user_id = app_user_id() AND role IN ('owner', 'admin')
$$;
--> statement-breakpoint
CREATE FUNCTION business_has_members(p_business uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM business_members WHERE business_id = p_business)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_business_ids(), app_business_admin_ids(), business_has_members(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_business_ids(), app_business_admin_ids(), business_has_members(uuid) TO app_rls;
--> statement-breakpoint
ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE businesses FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Read: the businesses you belong to, the one you just created, and inside a brand, that brand's business.
CREATE POLICY businesses_read ON businesses FOR SELECT USING (
  id IN (SELECT app_business_ids())
  OR created_by = app_user_id()
  OR id = (SELECT business_id FROM brands WHERE brands.id = app_brand_id())
);
--> statement-breakpoint
CREATE POLICY businesses_create ON businesses FOR INSERT WITH CHECK (created_by = app_user_id());
--> statement-breakpoint
CREATE POLICY businesses_update ON businesses FOR UPDATE
  USING (id IN (SELECT app_business_admin_ids())) WITH CHECK (id IN (SELECT app_business_admin_ids()));
--> statement-breakpoint
ALTER TABLE business_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE business_members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY business_members_read ON business_members FOR SELECT USING (business_id IN (SELECT app_business_ids()));
--> statement-breakpoint
-- Owners and admins manage the team. The creator of a new business may add themselves as its first owner.
CREATE POLICY business_members_insert ON business_members FOR INSERT WITH CHECK (
  business_id IN (SELECT app_business_admin_ids())
  OR (user_id = app_user_id() AND role = 'owner'
      AND business_id IN (SELECT id FROM businesses WHERE created_by = app_user_id())
      AND NOT business_has_members(business_id))
);
--> statement-breakpoint
CREATE POLICY business_members_update ON business_members FOR UPDATE
  USING (business_id IN (SELECT app_business_admin_ids())) WITH CHECK (business_id IN (SELECT app_business_admin_ids()));
--> statement-breakpoint
CREATE POLICY business_members_delete ON business_members FOR DELETE USING (business_id IN (SELECT app_business_admin_ids()));
