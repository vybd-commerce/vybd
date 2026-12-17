-- Knowledge search that can use its index.
--
-- Under row-level security Postgres won't use the full-text (GIN) index: the match operator (@@) isn't marked
-- leakproof, so it may only run after the brand check, row by row. Every search then read every passage the brand
-- has (about 20 ms at 10,000 items even with no match; see tests/knowledge-speed.test.ts). This function runs as
-- the table owner and applies the same rules itself: only the brand set for this transaction (app_brand_id(), set
-- by withBrand after checking membership), and only items the viewer may see, the same rule as visibleTo() in
-- src/lib/knowledge/store.ts. With no brand set it returns nothing.
--
-- It scores at most `cap` passages matching anywhere plus at most `cap` matching in the title, so a query that
-- matches nearly everything (one very common word) stays bounded; title matches are always among those scored.
-- The cap is taken before the visibility check, so a member can get fewer results than an owner for such a query.
CREATE FUNCTION search_knowledge_passages(
  q tsquery, q_title tsquery, viewer member_role, sees_restricted boolean, cap integer, max_rows integer
)
RETURNS TABLE (
  item_id uuid, version integer, ordinal integer, text text, title text, kind knowledge_kind,
  origin text, trust trust_level, visibility visibility, updated_at timestamp, score real
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  b uuid := app_brand_id();
BEGIN
  IF b IS NULL THEN
    RETURN;
  END IF;
  -- EXECUTE plans each call with the actual query, so Postgres can tell a rare word (use the index) from a
  -- common one; a plan made once for any query would have to guess.
  RETURN QUERY EXECUTE $q$
    WITH candidates AS (
      (SELECT c.id FROM knowledge_chunks c WHERE c.brand_id = $1 AND c.tsv @@ $3 LIMIT $5)
      UNION
      (SELECT c.id FROM knowledge_chunks c WHERE c.brand_id = $1 AND c.tsv @@ $2 LIMIT $5)
    )
    SELECT c.item_id, c.version, c.ordinal, c.text, i.title, i.kind, i.origin, i.trust, i.visibility, i.updated_at,
           ts_rank_cd(c.tsv, $2, 32)
    FROM candidates k
    JOIN knowledge_chunks c ON c.id = k.id
    JOIN knowledge_items i ON i.id = c.item_id
    WHERE i.brand_id = $1
      AND (
        i.visibility IN ('brand', 'shareable')
        OR (i.visibility = 'restricted' AND CASE
              WHEN $6 THEN (i.roles IS NULL OR $4 = ANY (i.roles))
              ELSE (i.roles IS NOT NULL AND $4 = ANY (i.roles))
            END)
      )
    ORDER BY 11 DESC, CASE i.trust WHEN 'trusted' THEN 0 WHEN 'internal' THEN 1 ELSE 2 END, i.updated_at DESC
    LIMIT $7
  $q$ USING b, q, q_title, viewer, cap, sees_restricted, max_rows;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION search_knowledge_passages(tsquery, tsquery, member_role, boolean, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION search_knowledge_passages(tsquery, tsquery, member_role, boolean, integer, integer) TO app_rls;
--> statement-breakpoint
-- Owner policies for the function above (FORCE row-level security applies to the owner too): read only.
CREATE POLICY search_read ON knowledge_items FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
CREATE POLICY search_read ON knowledge_chunks FOR SELECT TO CURRENT_USER USING (true);
