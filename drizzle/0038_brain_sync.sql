-- The brain's copy of brand records (vybd-brain CONTRACT.md §4). brain_sync remembers what the brain last got for
-- each record: a fingerprint of the record, and the version number the brain has (our own counter, so a record that
-- is hidden and shown again still moves forward). The worker sends whatever differs; a backfill is the same pass.
--
-- Only what every brand member may see is offered: brand and shareable knowledge that hasn't been replaced, active
-- beliefs, products that aren't archived, and the latest brief. Restricted and private items, product cost and stock
-- never leave. A record that stops qualifying, or is deleted, is sent as a delete.
CREATE TABLE brain_sync (
  record_type text NOT NULL,
  record_id uuid NOT NULL,
  business_id uuid NOT NULL,
  brand_id uuid NOT NULL,
  fingerprint text NOT NULL,
  version integer NOT NULL,
  synced_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT brain_sync_record_type_record_id_pk PRIMARY KEY (record_type, record_id)
);
--> statement-breakpoint
-- Like every brand table: a brand sees only its own rows. The worker reaches every brand through the functions below.
ALTER TABLE brain_sync ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE brain_sync FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON brain_sync FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
-- Records the brain doesn't have yet, or has an older copy of. p_businesses limits the pass (null: every business).
CREATE FUNCTION brain_sync_pending(p_businesses uuid[], p_limit integer)
RETURNS TABLE (record_type text, record_id uuid, business_id uuid, brand_id uuid, op text, version integer,
               fingerprint text, data jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH scope AS (
    SELECT b.id AS brand_id, b.business_id FROM brands b
    WHERE p_businesses IS NULL OR b.business_id = ANY (p_businesses)
  ), current AS (
    SELECT 'brief'::text AS record_type, bv.brand_id AS record_id, s.business_id, bv.brand_id,
           'v' || bv.version AS fingerprint
    FROM scope s
    JOIN LATERAL (SELECT * FROM brief_versions v WHERE v.brand_id = s.brand_id ORDER BY v.version DESC LIMIT 1) bv
      ON true
    UNION ALL
    SELECT 'belief', be.id, s.business_id, be.brand_id, 'v' || be.version
    FROM beliefs be JOIN scope s ON s.brand_id = be.brand_id
    WHERE be.active
    UNION ALL
    SELECT 'knowledge', k.id, s.business_id, k.brand_id,
           'v' || k.version || ':' || k.visibility || ':' || coalesce(k.check_by::text, '')
    FROM knowledge_items k JOIN scope s ON s.brand_id = k.brand_id
    WHERE k.visibility IN ('brand', 'shareable') AND k.replaced_by IS NULL
    UNION ALL
    SELECT 'product', p.id, s.business_id, p.brand_id, 'v' || p.version
    FROM products p JOIN scope s ON s.brand_id = p.brand_id
    WHERE p.status <> 'archived'
  ), changes AS (
    SELECT c.record_type, c.record_id, c.business_id, c.brand_id, 'upsert'::text AS op,
           coalesce(bs.version, 0) + 1 AS version, c.fingerprint
    FROM current c
    LEFT JOIN brain_sync bs ON bs.record_type = c.record_type AND bs.record_id = c.record_id
    WHERE bs.record_id IS NULL OR bs.fingerprint <> c.fingerprint
    UNION ALL
    SELECT bs.record_type, bs.record_id, bs.business_id, bs.brand_id, 'delete', bs.version + 1, 'deleted'
    FROM brain_sync bs
    WHERE bs.fingerprint <> 'deleted'
      AND (p_businesses IS NULL OR bs.business_id = ANY (p_businesses))
      AND NOT EXISTS (SELECT 1 FROM current c WHERE c.record_type = bs.record_type AND c.record_id = bs.record_id)
  )
  SELECT ch.record_type, ch.record_id, ch.business_id, ch.brand_id, ch.op, ch.version, ch.fingerprint,
    CASE WHEN ch.op = 'delete' THEN NULL
    WHEN ch.record_type = 'brief' THEN (
      SELECT jsonb_build_object('fields', v.fields) FROM brief_versions v
      WHERE v.brand_id = ch.record_id ORDER BY v.version DESC LIMIT 1)
    WHEN ch.record_type = 'belief' THEN (
      SELECT jsonb_build_object('kind', be.kind, 'text', be.text) FROM beliefs be WHERE be.id = ch.record_id)
    WHEN ch.record_type = 'knowledge' THEN (
      SELECT jsonb_strip_nulls(jsonb_build_object('title', kv.title, 'text', kv.text, 'origin', kv.origin,
               'trust', k.trust, 'checkBy', k.check_by::text))
      FROM knowledge_items k JOIN knowledge_versions kv ON kv.item_id = k.id AND kv.version = k.version
      WHERE k.id = ch.record_id)
    ELSE (
      SELECT jsonb_strip_nulls(jsonb_build_object('title', p.title, 'handle', p.handle, 'description', p.description,
               'productType', p.product_type, 'tags', to_jsonb(p.tags), 'currency', p.currency,
               'variants', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                              'title', pv.title, 'sku', pv.sku, 'price', pv.price::text,
                              'compareAtPrice', pv.compare_at_price::text)) ORDER BY pv.position), '[]'::jsonb)
                            FROM product_variants pv WHERE pv.product_id = p.id)))
      FROM products p WHERE p.id = ch.record_id)
    END
  FROM changes ch
  ORDER BY ch.business_id, ch.record_type, ch.record_id
  LIMIT p_limit
$$;
--> statement-breakpoint
-- The brain now has this version of the record (applied, duplicate, stale or rejected: none is worth resending).
CREATE FUNCTION brain_sync_mark(p_type text, p_id uuid, p_business uuid, p_brand uuid, p_fingerprint text,
                                p_version integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO brain_sync (record_type, record_id, business_id, brand_id, fingerprint, version, synced_at)
  VALUES (p_type, p_id, p_business, p_brand, p_fingerprint, p_version, now())
  ON CONFLICT (record_type, record_id) DO UPDATE
    SET fingerprint = excluded.fingerprint, version = GREATEST(brain_sync.version, excluded.version),
        synced_at = now()
$$;
--> statement-breakpoint
-- A business and its brands, for linking its space in the brain, and businesses.brain_space_id once linked.
CREATE FUNCTION brain_business(p_business uuid)
RETURNS TABLE (name text, brands jsonb, space_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT bu.name,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) ORDER BY b.created_at), '[]'::jsonb)
     FROM brands b WHERE b.business_id = bu.id),
    bu.brain_space_id
  FROM businesses bu WHERE bu.id = p_business
$$;
--> statement-breakpoint
CREATE FUNCTION brain_business_linked(p_business uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE businesses SET brain_space_id = p_business::text WHERE id = p_business AND brain_space_id IS NULL
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION brain_sync_pending(uuid[], integer), brain_sync_mark(text, uuid, uuid, uuid, text, integer),
  brain_business(uuid), brain_business_linked(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION brain_sync_pending(uuid[], integer), brain_sync_mark(text, uuid, uuid, uuid, text, integer),
  brain_business(uuid), brain_business_linked(uuid) TO app_rls;
