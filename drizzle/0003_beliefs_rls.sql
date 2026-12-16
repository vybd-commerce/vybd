-- Row-level security for beliefs (same policy as every brand table, see 0001_rls.sql).
ALTER TABLE beliefs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE beliefs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON beliefs FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
