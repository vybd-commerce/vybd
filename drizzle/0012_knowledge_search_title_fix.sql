-- Fix to search_knowledge_passages (0011): the title-match candidates must also match the search itself.
-- Before, a passage whose title held any one search word was scored even in the every-word search, so it was
-- reported as containing every word when it didn't (tests/knowledge.test.ts, "what a search tells the model").
CREATE OR REPLACE FUNCTION search_knowledge_passages(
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
      (SELECT c.id FROM knowledge_chunks c WHERE c.brand_id = $1 AND c.tsv @@ $3 AND c.tsv @@ $2 LIMIT $5)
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
