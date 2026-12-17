ALTER TABLE "approvals" ADD COLUMN "remind_at" timestamp DEFAULT now() + interval '72 hours' NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "reminded_at" timestamp;--> statement-breakpoint
-- Reminder sweep. Like the old expiry sweep it spans brands, so it runs as the table owner and does one thing:
-- mark pending approvals whose reminder time has passed as reminded (once), audit it, and return one row per
-- brand owner with how many requests are newly waiting on them. The worker emails those owners.
CREATE FUNCTION due_approval_reminders(at timestamp)
RETURNS TABLE (brand_id uuid, brand_name text, owner_email text, waiting integer)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH due AS (
    UPDATE approvals SET reminded_at = at
    WHERE decision = 'pending' AND reminded_at IS NULL AND remind_at <= at
    RETURNING id, approvals.action_id, approvals.brand_id
  ), audited AS (
    INSERT INTO audit_events (brand_id, actor_kind, actor_id, event, action_id, refs)
    SELECT d.brand_id, 'system', 'approval-reminder', 'policy.approval.reminded', d.action_id, jsonb_build_object('approvalId', d.id)
    FROM due d
    RETURNING 1
  )
  SELECT d.brand_id, b.name, u.email, count(*)::integer
  FROM due d
  JOIN brands b ON b.id = d.brand_id
  JOIN members m ON m.brand_id = d.brand_id AND m.role = 'owner'
  JOIN users u ON u.id = m.user_id
  WHERE u.email IS NOT NULL
  GROUP BY d.brand_id, b.name, u.email;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION due_approval_reminders(timestamp) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION due_approval_reminders(timestamp) TO app_rls;
--> statement-breakpoint
-- Owner policies for the function above (FORCE row-level security applies to the owner too): it may read
-- approvals, brands and members, mark a still-pending approval reminded, and write only the reminder audit.
CREATE POLICY sweeper_read ON approvals FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY sweeper_remind ON approvals FOR UPDATE TO CURRENT_USER USING (decision = 'pending') WITH CHECK (decision = 'pending');
--> statement-breakpoint
CREATE POLICY sweeper_read ON brands FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY sweeper_read ON members FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY sweeper_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'policy.approval.reminded');
