-- Resume safety net (P0-11). Approving a change starts the paused run's resume at once; if that start is
-- lost (a crash between the approval committing and the start), the worker's sweep finds the run here.
-- Like expire_due_approvals, it spans brands, so it runs as the owner and returns ids only.
CREATE FUNCTION runs_ready_to_resume()
RETURNS TABLE (run_id uuid, brand_id uuid, principal_id text, updated_at timestamp)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.id, r.brand_id, r.principal_id, r.updated_at FROM runs r
  WHERE r.status = 'waiting'
    AND EXISTS (SELECT 1 FROM actions a WHERE a.run_id = r.id)
    AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.run_id = r.id AND a.status = 'pending_approval');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION runs_ready_to_resume() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION runs_ready_to_resume() TO app_rls;
--> statement-breakpoint
-- Read-only owner policies for the function above (FORCE row-level security applies to the owner).
CREATE POLICY sweeper_read ON runs FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY sweeper_read ON actions FOR SELECT TO CURRENT_USER USING (true);
