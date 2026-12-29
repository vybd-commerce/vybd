CREATE TYPE "public"."job_event_kind" AS ENUM('status', 'progress', 'message', 'result');--> statement-breakpoint
CREATE TYPE "public"."job_fulfiller" AS ENUM('operator', 'ecosystem');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('draft', 'quoted', 'approved', 'in_progress', 'delivered', 'accepted', 'cancelled', 'failed');--> statement-breakpoint
CREATE TABLE "job_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"kind" "job_event_kind" NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actor_kind" "actor_kind" NOT NULL,
	"actor_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"type" text NOT NULL,
	"spec" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "job_status" DEFAULT 'quoted' NOT NULL,
	"price_cents" integer NOT NULL,
	"eta_days" integer NOT NULL,
	"fulfiller" "job_fulfiller" DEFAULT 'operator' NOT NULL,
	"operator_id" text,
	"engagement_id" text,
	"checkout_session" text,
	"payment_intent" text,
	"result" jsonb,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_events" ADD CONSTRAINT "job_events_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_events" ADD CONSTRAINT "job_events_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_operator_id_users_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_events_job_idx" ON "job_events" USING btree ("job_id","created_at");--> statement-breakpoint
CREATE INDEX "jobs_brand_idx" ON "jobs" USING btree ("brand_id","created_at");--> statement-breakpoint
CREATE INDEX "jobs_status_idx" ON "jobs" USING btree ("status","updated_at");--> statement-breakpoint
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE jobs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON jobs FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
ALTER TABLE job_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE job_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY brand_isolation ON job_events FOR ALL USING (brand_id = app_brand_id()) WITH CHECK (brand_id = app_brand_id());
--> statement-breakpoint
-- A job's history is insert-only for the app.
REVOKE UPDATE, DELETE, TRUNCATE ON job_events FROM app_rls;
--> statement-breakpoint
-- Vybd operators (users.role, set at sign-in from OPERATOR_EMAILS) work every brand's jobs from /ops.
CREATE FUNCTION app_is_operator() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM users WHERE id = app_user_id() AND role = 'operator')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_is_operator() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_is_operator() TO app_rls;
--> statement-breakpoint
CREATE POLICY operator_read ON jobs FOR SELECT USING (app_is_operator());
--> statement-breakpoint
CREATE POLICY operator_update ON jobs FOR UPDATE USING (app_is_operator()) WITH CHECK (app_is_operator());
--> statement-breakpoint
CREATE POLICY operator_read ON job_events FOR SELECT USING (app_is_operator());
--> statement-breakpoint
CREATE POLICY operator_insert ON job_events FOR INSERT WITH CHECK (app_is_operator() AND actor_kind = 'operator' AND actor_id = app_user_id());
--> statement-breakpoint
-- The operators' queue: jobs with their brand's name, which operators can't otherwise read.
CREATE FUNCTION ops_job_queue() RETURNS TABLE (id uuid, brand_id uuid, brand_name text, type text, status job_status, price_cents integer,
  fulfiller job_fulfiller, operator_id text, created_at timestamp, updated_at timestamp)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT j.id, j.brand_id, b.name, j.type, j.status, j.price_cents, j.fulfiller, j.operator_id, j.created_at, j.updated_at
  FROM jobs j JOIN brands b ON b.id = j.brand_id
  WHERE app_is_operator()
  ORDER BY j.updated_at DESC
  LIMIT 200
$$;
--> statement-breakpoint
-- Payment confirmed (Stripe webhook, or the local test checkout): the quoted job is paid and starts. Only the
-- checkout the job was approved with counts. Idempotent: a repeat delivery returns 'already'.
CREATE FUNCTION job_paid(p_job uuid, p_session text, p_intent text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF j.checkout_session IS DISTINCT FROM p_session THEN RETURN 'mismatch'; END IF;
  IF j.status <> 'quoted' THEN RETURN 'already'; END IF;
  UPDATE jobs SET status = 'in_progress', payment_intent = p_intent, updated_at = now() WHERE id = p_job;
  INSERT INTO job_events (brand_id, job_id, kind, payload, actor_kind, actor_id) VALUES
    (j.brand_id, p_job, 'status', jsonb_build_object('from', 'quoted', 'to', 'approved', 'note', 'Payment received'), 'system', NULL),
    (j.brand_id, p_job, 'status', jsonb_build_object('from', 'approved', 'to', 'in_progress'), 'system', NULL);
  RETURN 'ok';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION ops_job_queue(), job_paid(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ops_job_queue(), job_paid(uuid, text, text) TO app_rls;
