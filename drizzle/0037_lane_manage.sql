-- Lanes: Marketing, Sales and Operations join the defaults (keep in sync with DEFAULT_LANES in src/lib/contracts),
-- and owners and admins can add, rename and remove lanes.
--
-- Every existing brand gets the new defaults after its current lanes, keeping any order it has. FORCE is lifted on
-- brands for the read, as in 0036.
ALTER TABLE brands NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO lanes (brand_id, key, title, position)
SELECT b.id, d.key, d.title, coalesce((SELECT max(l.position) FROM lanes l WHERE l.brand_id = b.id), -1) + d.n
FROM brands b
CROSS JOIN (VALUES ('marketing', 'Marketing', 1), ('sales', 'Sales', 2), ('operations', 'Operations', 3)) AS d(key, title, n)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE brands FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- An owner or admin may now rename a lane someone else owns, so the row they write back may keep that owner.
DROP POLICY lane_claim ON lanes;
--> statement-breakpoint
CREATE POLICY lane_claim ON lanes AS RESTRICTIVE FOR UPDATE
  USING (owner_id IS NULL OR owner_id = app_user_id() OR app_is_brand_admin())
  WITH CHECK (owner_id IS NULL OR owner_id = app_user_id() OR app_is_brand_admin());
--> statement-breakpoint
-- Policies can't compare the old row with the new one, so a member claiming a lane could otherwise retitle it too.
-- Only the app's role is held to this; migrations run as the tables' owner.
CREATE FUNCTION lanes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_has_role(current_user, 'app_rls', 'MEMBER')
     AND (NEW.key IS DISTINCT FROM OLD.key OR NEW.title IS DISTINCT FROM OLD.title
          OR NEW.position IS DISTINCT FROM OLD.position OR NEW.brand_id IS DISTINCT FROM OLD.brand_id)
     AND NOT app_is_brand_admin() THEN
    RAISE EXCEPTION 'Only the brand''s owner or an admin can rename or move a lane' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER lanes_guard BEFORE UPDATE ON lanes FOR EACH ROW EXECUTE FUNCTION lanes_guard();
