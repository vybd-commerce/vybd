CREATE TABLE "work_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"event" text NOT NULL,
	"job_id" uuid,
	"received_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "work_task_id" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "approved_by" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Only the functions below touch deliveries.
REVOKE ALL ON work_deliveries FROM app_rls;
--> statement-breakpoint
ALTER TABLE work_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Paid ecosystem jobs not yet posted to vybd-work, with what the engagement needs. The worker posts them.
CREATE FUNCTION work_jobs_to_post() RETURNS TABLE (id uuid, brand_id uuid, brand_name text, type text, spec jsonb, posted_by text, price_cents integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT j.id, j.brand_id, b.name, j.type, j.spec, coalesce(j.approved_by, j.created_by), j.price_cents
  FROM jobs j JOIN brands b ON b.id = j.brand_id
  WHERE j.fulfiller = 'ecosystem' AND j.status = 'in_progress' AND j.engagement_id IS NULL
  ORDER BY j.updated_at
  LIMIT 50
$$;
--> statement-breakpoint
CREATE FUNCTION set_job_engagement(p_job uuid, p_engagement text, p_task text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j jobs%ROWTYPE;
BEGIN
  UPDATE jobs SET engagement_id = p_engagement, work_task_id = p_task, updated_at = now()
  WHERE id = p_job AND engagement_id IS NULL RETURNING * INTO j;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO job_events (brand_id, job_id, kind, payload, actor_kind)
  VALUES (j.brand_id, p_job, 'progress', jsonb_build_object('note', 'Posted to Vybd Work, waiting for a contributor'), 'system');
  RETURN true;
END;
$$;
--> statement-breakpoint
-- A signed vybd-work webhook, already verified by the app: dedupe on the delivery id, add it to the job's history and,
-- where CONTRACT.md §3.3 says so, move the job. 'retry' means a paid job isn't linked to that engagement yet.
CREATE FUNCTION apply_work_event(p_delivery text, p_event text, p_job uuid, p_engagement text, p_kind job_event_kind,
  p_payload jsonb, p_to job_status, p_result jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  j jobs%ROWTYPE;
  allowed boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM work_deliveries WHERE id = p_delivery) THEN RETURN 'duplicate'; END IF;
  SELECT * INTO j FROM jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND OR j.fulfiller <> 'ecosystem' THEN RETURN 'unknown_job'; END IF;
  IF j.engagement_id IS NULL THEN RETURN CASE WHEN j.status = 'in_progress' THEN 'retry' ELSE 'unknown_job' END; END IF;
  IF j.engagement_id <> p_engagement THEN RETURN 'wrong_engagement'; END IF;
  INSERT INTO work_deliveries (id, event, job_id) VALUES (p_delivery, p_event, p_job) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;
  INSERT INTO job_events (brand_id, job_id, kind, payload, actor_kind) VALUES (j.brand_id, p_job, p_kind, p_payload, 'system');
  -- An ongoing job follows its engagement; its tasks come and go inside it.
  allowed := p_to IS NOT NULL AND NOT (coalesce(j.spec->>'duration', '') = 'ongoing' AND p_event LIKE 'task.%') AND (j.status, p_to) IN (
    ('in_progress', 'delivered'), ('in_progress', 'accepted'), ('in_progress', 'cancelled'), ('in_progress', 'failed'),
    ('delivered', 'accepted'), ('delivered', 'in_progress'), ('delivered', 'cancelled'), ('failed', 'in_progress'));
  IF allowed THEN
    UPDATE jobs SET status = p_to, result = coalesce(p_result, result), updated_at = now() WHERE id = p_job;
    INSERT INTO job_events (brand_id, job_id, kind, payload, actor_kind)
    VALUES (j.brand_id, p_job, 'status', jsonb_build_object('from', j.status, 'to', p_to, 'note', p_event), 'system');
  ELSE
    UPDATE jobs SET updated_at = now() WHERE id = p_job;
  END IF;
  RETURN 'ok';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION work_jobs_to_post(), set_job_engagement(uuid, text, text),
  apply_work_event(text, text, uuid, text, job_event_kind, jsonb, job_status, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION work_jobs_to_post(), set_job_engagement(uuid, text, text),
  apply_work_event(text, text, uuid, text, job_event_kind, jsonb, job_status, jsonb) TO app_rls;
