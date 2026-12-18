ALTER TABLE "research_claims" DROP COLUMN "fact_id";--> statement-breakpoint
-- Sweep for research claims nobody will use. A person's claims are private (0022), so nothing else would ever
-- remove them. This deletes, for every brand and person, claims never sent to the owner within `unsent_days` of
-- being saved, and claims whose latest propose_to_brain request was decided without them (rejected, failed, or
-- left out of a batch) more than `declined_days` ago. Claims waiting for the owner are never touched. Approved
-- claims are already gone: their private copy is deleted when they enter the brain. It audits a count per brand
-- (never the claims' content) and returns the same. It spans brands, so it runs as the table owner, like 0015.
CREATE FUNCTION sweep_research_claims(now_at timestamp, unsent_days integer, declined_days integer)
RETURNS TABLE (brand_id uuid, removed bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH latest AS (
    SELECT c.id, c.created_at, p.status, p.decided_at
    FROM research_claims c
    LEFT JOIN LATERAL (
      SELECT a.status, coalesce(ap.decided_at, a.executed_at, a.created_at) AS decided_at
      FROM actions a
      LEFT JOIN approvals ap ON ap.action_id = a.id
      WHERE a.brand_id = c.brand_id
        AND a.principal_id = c.user_id
        AND a.tool = 'propose_to_brain'
        AND a.input -> 'claimIds' ? c.id::text
      ORDER BY a.created_at DESC
      LIMIT 1
    ) p ON true
  ), gone AS (
    DELETE FROM research_claims c
    USING latest l
    WHERE c.id = l.id
      AND (
        (l.status IS NULL AND l.created_at < now_at - make_interval(days => unsent_days))
        OR (l.status NOT IN ('pending_approval', 'approved') AND l.decided_at < now_at - make_interval(days => declined_days))
      )
    RETURNING c.brand_id
  ), counts AS (
    SELECT g.brand_id, count(*) AS removed FROM gone g GROUP BY g.brand_id
  ), audited AS (
    INSERT INTO audit_events (brand_id, actor_kind, actor_id, event, refs)
    SELECT k.brand_id, 'system', 'research-sweep', 'research.claims.swept', jsonb_build_object('count', k.removed)
    FROM counts k
    RETURNING 1
  )
  SELECT k.brand_id, k.removed FROM counts k;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sweep_research_claims(timestamp, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sweep_research_claims(timestamp, integer, integer) TO app_rls;
--> statement-breakpoint
-- Owner policies for the function (FORCE row-level security applies to the owner too). It reads actions and
-- approvals through the sweeper_read policies of 0006/0008.
CREATE POLICY research_sweep_read ON research_claims FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY research_sweep_delete ON research_claims FOR DELETE TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY research_sweep_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'research.claims.swept');
