ALTER TABLE "knowledge_items" ADD COLUMN "replaced_by" uuid;--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD COLUMN "check_by" date;--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD COLUMN "confirmed_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_replaced_by_knowledge_items_id_fk" FOREIGN KEY ("replaced_by") REFERENCES "public"."knowledge_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_items_replaced_by_idx" ON "knowledge_items" USING btree ("replaced_by");--> statement-breakpoint
-- Existing items count as confirmed when they last changed.
UPDATE knowledge_items SET confirmed_at = updated_at;
--> statement-breakpoint
-- Search (as in 0014), plus: an item replaced by a newer one no longer comes up, each passage says when its item
-- was last confirmed and when it should be checked again, and among equals the more recently confirmed comes first.
DROP FUNCTION search_knowledge_passages(tsquery, tsquery, tsquery, member_role, boolean, integer, integer);
--> statement-breakpoint
CREATE FUNCTION search_knowledge_passages(
  q_all tsquery, q_any tsquery, q_title tsquery, viewer member_role, sees_restricted boolean, cap integer, max_rows integer
)
RETURNS TABLE (
  item_id uuid, version integer, ordinal integer, text text, title text, kind knowledge_kind,
  origin text, trust trust_level, visibility visibility, updated_at timestamp, score real, matched_all boolean,
  confirmed_at timestamp, check_by date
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
           ts_rank_cd(c.tsv, $3, 32), c.tsv @@ $2, i.confirmed_at, i.check_by
    FROM candidates k
    JOIN knowledge_chunks c ON c.id = k.id
    JOIN knowledge_items i ON i.id = c.item_id
    WHERE i.brand_id = $1
      AND i.replaced_by IS NULL
      AND (
        i.visibility IN ('brand', 'shareable')
        OR (i.visibility = 'restricted' AND CASE
              WHEN $7 THEN (i.roles IS NULL OR $5 = ANY (i.roles))
              ELSE (i.roles IS NOT NULL AND $5 = ANY (i.roles))
            END)
      )
    ORDER BY 12 DESC, 11 DESC, CASE i.trust WHEN 'trusted' THEN 0 WHEN 'internal' THEN 1 ELSE 2 END, i.confirmed_at DESC
    LIMIT $8
  $q$ USING b, q_all, q_any, q_title, viewer, cap, sees_restricted, max_rows;
END
$fn$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION search_knowledge_passages(tsquery, tsquery, tsquery, member_role, boolean, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION search_knowledge_passages(tsquery, tsquery, tsquery, member_role, boolean, integer, integer) TO app_rls;
