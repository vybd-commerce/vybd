ALTER TABLE "invites" ADD COLUMN "shared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "invites_shared_live_idx" ON "invites" USING btree ("brand_id") WHERE "invites"."shared" and "invites"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_shared_member" CHECK (NOT "shared" OR ("role" = 'member' AND "email" IS NULL));
--> statement-breakpoint
-- As 0020, plus the shared link: it adds each person who uses it as a member and is never marked used.
CREATE OR REPLACE FUNCTION accept_invite(p_hash text)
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
  IF NOT inv.shared THEN
    UPDATE invites SET accepted_at = now(), accepted_by = me WHERE token_hash = p_hash;
  END IF;
  IF EXISTS (SELECT 1 FROM members m WHERE m.brand_id = inv.brand_id AND m.user_id = me) THEN
    RETURN QUERY SELECT inv.brand_id, 'already_member'; RETURN;
  END IF;
  INSERT INTO members (brand_id, user_id, role) VALUES (inv.brand_id, me, inv.role);
  INSERT INTO audit_events (brand_id, principal_id, actor_kind, actor_id, event, refs)
  VALUES (inv.brand_id, me, 'person', me, 'identity.member.joined',
          jsonb_build_object('role', inv.role, 'inviteId', inv.id, 'invitedBy', inv.created_by, 'shared', inv.shared));
  RETURN QUERY SELECT inv.brand_id, 'joined';
END;
$$;
