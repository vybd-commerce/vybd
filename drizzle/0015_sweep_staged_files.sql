-- Sweep for uploaded files that never became knowledge.
--
-- An upload is stored and staged (a knowledge_files row with no item) before it's added; a request that needs
-- the owner keeps it staged until they decide. If the owner rejects it, or adding it failed, the file would
-- stay forever. This removes staged files older than `older_than` that no request still waiting for the owner
-- refers to, audits each, and returns their storage keys so the worker deletes the bytes. It spans brands, so
-- it runs as the table owner (like due_approval_reminders, 0008). A file that became an item is never touched.
CREATE FUNCTION sweep_staged_files(older_than timestamp)
RETURNS TABLE (brand_id uuid, file_id uuid, storage_key text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH gone AS (
    DELETE FROM knowledge_files f
    WHERE f.item_id IS NULL
      AND f.created_at < older_than
      AND NOT EXISTS (
        SELECT 1 FROM approvals ap
        JOIN actions a ON a.id = ap.action_id
        WHERE ap.brand_id = f.brand_id
          AND ap.decision = 'pending'
          AND a.input -> 'items' @> jsonb_build_array(jsonb_build_object('fileId', f.id::text))
      )
    RETURNING f.brand_id, f.id, f.storage_key, f.name
  ), audited AS (
    INSERT INTO audit_events (brand_id, actor_kind, actor_id, event, refs)
    SELECT g.brand_id, 'system', 'file-sweep', 'knowledge.file.swept', jsonb_build_object('fileId', g.id, 'name', g.name)
    FROM gone g
    RETURNING 1
  )
  SELECT g.brand_id, g.id, g.storage_key FROM gone g;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION sweep_staged_files(timestamp) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION sweep_staged_files(timestamp) TO app_rls;
--> statement-breakpoint
-- Owner policies for the function (FORCE row-level security applies to the owner too). It reads approvals and
-- actions through the sweeper_read policies of 0006/0008; here it may also read and delete only staged files,
-- and write only its own audit event.
CREATE POLICY file_sweep_read ON knowledge_files FOR SELECT TO CURRENT_USER USING (item_id IS NULL);
--> statement-breakpoint
CREATE POLICY file_sweep_delete ON knowledge_files FOR DELETE TO CURRENT_USER USING (item_id IS NULL);
--> statement-breakpoint
CREATE POLICY file_sweep_audit ON audit_events FOR INSERT TO CURRENT_USER WITH CHECK (event = 'knowledge.file.swept');
