ALTER TABLE "invites" ADD COLUMN "id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "accepted_at" timestamp;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "accepted_by" text;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_id_unique" UNIQUE("id");--> statement-breakpoint
-- Joining a brand from an invite link. The person isn't a member yet, so row-level security hides the invite from
-- them; these two functions run as the table owner and do only this: describe one invite by its token hash, and
-- turn it into a membership for the signed-in person (app_user_id()) when the invited address is theirs.
CREATE FUNCTION invite_lookup(p_hash text)
RETURNS TABLE (brand_id uuid, brand_name text, role member_role, email text, invited_by text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.brand_id, b.name, i.role, i.email, coalesce(u.name, u.email),
    CASE WHEN i.revoked_at IS NOT NULL THEN 'revoked'
         WHEN i.accepted_at IS NOT NULL THEN 'used'
         WHEN i.expires_at < now() THEN 'expired'
         ELSE 'open' END
  FROM invites i
  JOIN brands b ON b.id = i.brand_id
  LEFT JOIN users u ON u.id = i.created_by
  WHERE i.token_hash = p_hash;
$$;
--> statement-breakpoint
CREATE FUNCTION accept_invite(p_hash text)
RETURNS TABLE (brand_id uuid, status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  inv invites%ROWTYPE;
  me text := app_user_id();
  my_email text;
BEGIN
  IF me IS NULL THEN RETURN QUERY SELECT NULL::uuid, 'signed_out'; RETURN; END IF;
  SELECT * INTO inv FROM invites WHERE token_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN QUERY SELECT NULL::uuid, 'invalid'; RETURN; END IF;
  IF inv.accepted_at IS NOT NULL THEN
    RETURN QUERY SELECT inv.brand_id, CASE WHEN inv.accepted_by = me THEN 'joined' ELSE 'used' END; RETURN;
  END IF;
  IF inv.revoked_at IS NOT NULL THEN RETURN QUERY SELECT inv.brand_id, 'revoked'; RETURN; END IF;
  IF inv.expires_at < now() THEN RETURN QUERY SELECT inv.brand_id, 'expired'; RETURN; END IF;
  SELECT u.email INTO my_email FROM users u WHERE u.id = me;
  IF inv.email IS NOT NULL AND lower(coalesce(my_email, '')) <> lower(inv.email) THEN
    RETURN QUERY SELECT inv.brand_id, 'wrong_email'; RETURN;
  END IF;
  UPDATE invites SET accepted_at = now(), accepted_by = me WHERE token_hash = p_hash;
  IF EXISTS (SELECT 1 FROM members m WHERE m.brand_id = inv.brand_id AND m.user_id = me) THEN
    RETURN QUERY SELECT inv.brand_id, 'already_member'; RETURN;
  END IF;
  INSERT INTO members (brand_id, user_id, role) VALUES (inv.brand_id, me, inv.role);
  INSERT INTO audit_events (brand_id, principal_id, actor_kind, actor_id, event, refs)
  VALUES (inv.brand_id, me, 'person', me, 'identity.member.joined',
          jsonb_build_object('role', inv.role, 'inviteId', inv.id, 'invitedBy', inv.created_by));
  RETURN QUERY SELECT inv.brand_id, 'joined';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION invite_lookup(text), accept_invite(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION invite_lookup(text), accept_invite(text) TO app_rls;
--> statement-breakpoint
-- Owner policies for the functions above (FORCE row-level security applies to the owner too).
CREATE POLICY invite_accept_read ON invites FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY invite_accept_use ON invites FOR UPDATE TO CURRENT_USER USING (accepted_at IS NULL AND revoked_at IS NULL) WITH CHECK (accepted_by = app_user_id());
--> statement-breakpoint
CREATE POLICY invite_accept_join ON members FOR INSERT TO CURRENT_USER WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY invite_accept_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'identity.member.joined');
