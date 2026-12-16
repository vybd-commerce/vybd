-- Approval expiry sweep (P0-8). A sweep spans brands, so it can't run under one brand's context.
-- This SECURITY DEFINER function runs as the table owner and does exactly one thing: expire pending
-- approvals past their deadline, mark their actions expired, and audit it. The app role may only call it.
CREATE FUNCTION expire_due_approvals(at timestamp)
RETURNS TABLE (approval_id uuid, action_id uuid, brand_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH expired AS (
    UPDATE approvals SET decision = 'expired', decided_at = at
    WHERE decision = 'pending' AND expires_at <= at
    RETURNING id, approvals.action_id, approvals.brand_id
  ), actions_done AS (
    UPDATE actions a SET status = 'expired'
    FROM expired e WHERE a.id = e.action_id AND a.status = 'pending_approval'
    RETURNING a.id
  ), audited AS (
    INSERT INTO audit_events (brand_id, actor_kind, actor_id, event, action_id, refs)
    SELECT e.brand_id, 'system', 'approval-sweeper', 'policy.approval.expired', e.action_id, jsonb_build_object('approvalId', e.id)
    FROM expired e
    RETURNING 1
  )
  SELECT e.id, e.action_id, e.brand_id FROM expired e;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION expire_due_approvals(timestamp) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION expire_due_approvals(timestamp) TO app_rls;
--> statement-breakpoint
-- FORCE row-level security applies to the owner too, so give the owner (who runs the function) narrow
-- policies on exactly the rows and tables the sweep touches. The app never connects as the owner.
CREATE POLICY sweeper_expire ON approvals FOR ALL TO CURRENT_USER USING (true) WITH CHECK (decision = 'expired');
--> statement-breakpoint
CREATE POLICY sweeper_expire ON actions FOR ALL TO CURRENT_USER USING (true) WITH CHECK (status = 'expired');
--> statement-breakpoint
CREATE POLICY sweeper_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'policy.approval.expired');
