-- Knowledge search in one pass (replaces 0011/0012's function).
--
-- Search used to run twice for a multi-word query: passages with every word, then, if too few, passages with
-- any. That doubled the time of most searches (p50 8 ms → 18 ms at 10,000 items). Now one query gathers three
-- candidate sets through the full-text index (every word, any word, title), each capped, and sorts the
-- every-word passages first. `matched_all` says which kind each passage is. Passages with only some of the words
-- only fill what's left after the every-word ones, so fewer of them are scored (a fifth of the cap): scoring is
-- most of a search's cost. Same brand and visibility rules as
-- before (see 0011): only the brand set for this transaction, only what the viewer may see.
DROP FUNCTION search_knowledge_passages(tsquery, tsquery, member_role, boolean, integer, integer);
--> statement-breakpoint
CREATE FUNCTION search_knowledge_passages(
  q_all tsquery, q_any tsquery, q_title tsquery, viewer member_role, sees_restricted boolean, cap integer, max_rows integer
)
RETURNS TABLE (
  item_id uuid, version integer, ordinal integer, text text, title text, kind knowledge_kind,
  origin text, trust trust_level, visibility visibility, updated_at timestamp, score real, matched_all boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  b uuid := app_brand_id();
BEGIN
  IF b IS NULL THEN
    RETURN;
  END IF;
  -- EXECUTE plans each call with the actual query (see 0011).
  RETURN QUERY EXECUTE $q$
    WITH candidates AS (
      (SELECT c.id FROM knowledge_chunks c WHERE c.brand_id = $1 AND c.tsv @@ $2 LIMIT $6)
      UNION
      (SELECT c.id FROM knowledge_chunks c WHERE c.brand_id = $1 AND c.tsv @@ $4 AND c.tsv @@ $3 LIMIT $6)
      UNION
      (SELECT c.id FROM knowledge_chunks c WHERE c.brand_id = $1 AND c.tsv @@ $3 LIMIT GREATEST($6 / 5, $8))
    )
    SELECT c.item_id, c.version, c.ordinal, c.text, i.title, i.kind, i.origin, i.trust, i.visibility, i.updated_at,
           ts_rank_cd(c.tsv, $3, 32), c.tsv @@ $2
    FROM candidates k
    JOIN knowledge_chunks c ON c.id = k.id
    JOIN knowledge_items i ON i.id = c.item_id
    WHERE i.brand_id = $1
      AND (
        i.visibility IN ('brand', 'shareable')
        OR (i.visibility = 'restricted' AND CASE
              WHEN $7 THEN (i.roles IS NULL OR $5 = ANY (i.roles))
              ELSE (i.roles IS NOT NULL AND $5 = ANY (i.roles))
            END)
      )
    ORDER BY 12 DESC, 11 DESC, CASE i.trust WHEN 'trusted' THEN 0 WHEN 'internal' THEN 1 ELSE 2 END, i.updated_at DESC
    LIMIT $8
  $q$ USING b, q_all, q_any, q_title, viewer, cap, sees_restricted, max_rows;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION search_knowledge_passages(tsquery, tsquery, tsquery, member_role, boolean, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION search_knowledge_passages(tsquery, tsquery, tsquery, member_role, boolean, integer, integer) TO app_rls;
