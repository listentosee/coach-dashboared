-- Read-only catalog checks by default. Optional behavior checks require a marked
-- disposable database and its local superuser. All fixture changes roll back.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  target record;
  columns_found text[];
  subject name;
  routine regprocedure;
  legacy_roles name[] := ARRAY['anon','authenticated','authenticator','service_role','coach_admin','coach_ingress'];
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('coach_app', 'job_queue_settings', 'SELECT', ARRAY['id','paused_reason','processing_enabled']),
    ('coach_app', 'job_worker_runs', 'SELECT', ARRAY['id']),
    ('coach_app', 'job_worker_runs', 'INSERT', ARRAY['http_method','source','started_at','user_agent']),
    ('coach_app', 'job_worker_runs', 'UPDATE', ARRAY['completed_at','error_message','failed','message','processed','results','status','succeeded']),
    ('coach_admin', 'job_worker_runs', 'SELECT', ARRAY['id']),
    ('coach_admin', 'job_worker_runs', 'INSERT', ARRAY['http_method','source','started_at','user_agent']),
    ('coach_admin', 'job_worker_runs', 'UPDATE', ARRAY['completed_at','error_message','failed','message','processed','results','status','succeeded'])
  ) AS grants(role_name, table_name, privilege, column_names)
  LOOP
    SELECT array_agg(a.attname::text ORDER BY a.attname)
    INTO columns_found
    FROM pg_attribute a
    WHERE a.attrelid = format('public.%I', target.table_name)::regclass
      AND a.attnum > 0 AND NOT a.attisdropped
      AND has_column_privilege(target.role_name, a.attrelid, a.attnum, target.privilege);
    IF columns_found IS DISTINCT FROM target.column_names OR (
      has_table_privilege(target.role_name, format('public.%I', target.table_name),
        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
    ) THEN
      RAISE EXCEPTION 'Scoped job worker column privileges do not match';
    END IF;
  END LOOP;
  IF has_any_column_privilege('coach_app', 'public.job_queue_settings', 'INSERT, UPDATE, REFERENCES')
    OR has_any_column_privilege('coach_admin', 'public.job_queue_settings', 'SELECT, INSERT, UPDATE, REFERENCES')
    OR has_any_column_privilege('coach_ingress', 'public.job_worker_runs', 'SELECT, INSERT, UPDATE, REFERENCES')
  THEN
    RAISE EXCEPTION 'A workload has an unexpected job settings or diagnostics privilege';
  END IF;
  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, 'public.job_queue', 'SELECT, INSERT, UPDATE, REFERENCES')
      OR has_table_privilege(subject, 'public.job_queue', 'DELETE, TRUNCATE, TRIGGER')
      OR has_function_privilege(subject, 'public.job_queue_claim(integer, interval)', 'EXECUTE')
      OR has_function_privilege(subject, 'public.job_queue_mark_succeeded(uuid, jsonb)', 'EXECUTE')
      OR has_function_privilege(subject, 'public.job_queue_mark_failed(uuid, text, integer)', 'EXECUTE')
      OR has_function_privilege(subject, 'public.job_queue_mark_failed(uuid, text, interval)', 'EXECUTE')
    THEN
      RAISE EXCEPTION 'A workload has direct queue access or legacy worker execution';
    END IF;
  END LOOP;

  FOREACH routine IN ARRAY ARRAY[
    'public.job_worker_claim(integer)'::regprocedure,
    'public.job_worker_succeed(uuid, integer, jsonb)'::regprocedure,
    'public.job_worker_fail(uuid, integer, text, integer)'::regprocedure,
    'public.job_worker_prune_succeeded(uuid)'::regprocedure
  ] LOOP
    IF NOT has_function_privilege('coach_app', routine, 'EXECUTE')
      OR has_function_privilege('coach_app', routine, 'EXECUTE WITH GRANT OPTION')
      OR NOT EXISTS (
        SELECT FROM pg_proc p WHERE p.oid = routine AND p.prosecdef AND p.proowner = 'postgres'::regrole
          AND p.proconfig = CASE WHEN p.proname IN ('job_worker_succeed', 'job_worker_fail')
            THEN ARRAY['search_path=pg_catalog, public, pg_temp'] ELSE ARRAY['search_path=""'] END
      ) THEN
      RAISE EXCEPTION 'Scoped worker routine ownership, configuration or execution does not match';
    END IF;
    FOREACH subject IN ARRAY legacy_roles LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') THEN
        RAISE EXCEPTION 'A legacy or unrelated role can execute a new worker routine';
      END IF;
    END LOOP;
  END LOOP;

  IF EXISTS (
    SELECT FROM pg_policies p WHERE p.schemaname = 'public'
      AND p.tablename IN ('job_queue_settings', 'job_worker_runs') AND 'public' = ANY(p.roles)
  ) OR (
    SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND (
      (p.policyname IN ('job_queue_settings_admin','job_worker_runs_admin_read') AND p.roles = ARRAY['authenticated']::name[])
      OR (p.policyname IN ('job_queue_settings_service_role','job_worker_runs_service_role_full')
         AND p.roles = ARRAY['service_role']::name[])
    )
  ) <> 4 THEN
    RAISE EXCEPTION 'Legacy role policy targets do not match';
  END IF;

  FOR target IN SELECT * FROM (VALUES
    ('job_queue_settings', 'job_queue_settings_coach_app_select', 'coach_app', 'SELECT', '(id = 1)'),
    ('job_worker_runs', 'job_worker_runs_coach_app_select', 'coach_app', 'SELECT', '(source = ''vercel_cron_secret''::text)'),
    ('job_worker_runs', 'job_worker_runs_coach_app_insert', 'coach_app', 'INSERT', '(source = ''vercel_cron_secret''::text)'),
    ('job_worker_runs', 'job_worker_runs_coach_app_update', 'coach_app', 'UPDATE', '(source = ''vercel_cron_secret''::text)'),
    ('job_worker_runs', 'job_worker_runs_coach_admin_select', 'coach_admin', 'SELECT', '(source = ''admin_manual''::text)'),
    ('job_worker_runs', 'job_worker_runs_coach_admin_insert', 'coach_admin', 'INSERT', '(source = ''admin_manual''::text)'),
    ('job_worker_runs', 'job_worker_runs_coach_admin_update', 'coach_admin', 'UPDATE', '(source = ''admin_manual''::text)')
  ) AS policies(table_name, policy_name, role_name, verb, predicate)
  LOOP
    IF NOT EXISTS (
      SELECT FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = target.table_name
        AND p.policyname = target.policy_name AND p.roles = ARRAY[target.role_name]::name[]
        AND p.cmd = target.verb AND p.permissive = 'PERMISSIVE'
        AND p.qual IS NOT DISTINCT FROM CASE WHEN target.verb <> 'INSERT' THEN target.predicate END
        AND p.with_check IS NOT DISTINCT FROM CASE WHEN target.verb <> 'SELECT' THEN target.predicate END
    ) THEN
      RAISE EXCEPTION 'Scoped worker policy target or source predicate does not match';
    END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3a_local_fixture}
\if :b3a_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog;

DO $assert_disposable$
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3a job worker assertion fixture'
  THEN
    RAISE EXCEPTION 'The job worker behavior assertion requires the disposable fixture database marker';
  END IF;
END;
$assert_disposable$;

-- Keep seeded jobs out of the chosen fixture batch. This transaction rolls back.
UPDATE public.job_queue SET status = 'cancelled' WHERE status IN ('pending', 'running');
INSERT INTO public.job_queue_settings (id, processing_enabled, paused_reason)
VALUES (1, false, 'fixture pause')
ON CONFLICT (id) DO UPDATE SET processing_enabled = false, paused_reason = 'fixture pause';

INSERT INTO public.job_queue (id, task_type, status, attempts, run_at, updated_at, is_recurring, recurrence_interval_minutes)
VALUES
  ('05300000-0000-4000-8000-000000000001', 'fixture_b3a', 'pending', 0, now() - interval '2 hours', now(), false, NULL),
  ('05300000-0000-4000-8000-000000000002', 'fixture_b3a', 'running', 2, now() - interval '1 hour', now() - interval '31 minutes', false, NULL),
  ('05300000-0000-4000-8000-000000000003', 'fixture_b3a', 'succeeded', 1, now(), now(), true, 5),
  ('05300000-0000-4000-8000-000000000004', 'fixture_b3a', 'failed', 1, now(), now(), false, NULL),
  ('05300000-0000-4000-8000-000000000005', 'fixture_b3a', 'running', 1, now(), now() - interval '29 minutes', false, NULL),
  ('05300000-0000-4000-8000-000000000006', 'fixture_b3a', 'running', 3, now(), now(), true, 5);

INSERT INTO public.job_worker_runs(id, source)
VALUES ('05300000-0000-4000-8000-000000000011', 'admin_manual'),
       ('05300000-0000-4000-8000-000000000012', 'vercel_cron_secret');

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $paused$
DECLARE
  invalid integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.job_queue_settings WHERE id = 1
       AND processing_enabled IS FALSE AND paused_reason = 'fixture pause')
    OR EXISTS (SELECT FROM public.job_worker_claim(1))
  THEN
    RAISE EXCEPTION 'Paused worker claim was not denied';
  END IF;
  FOREACH invalid IN ARRAY ARRAY[0, 11, NULL]::integer[] LOOP
    BEGIN
      PERFORM public.job_worker_claim(invalid);
      RAISE EXCEPTION 'Unbounded claim was accepted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
END;
$paused$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
UPDATE public.job_queue_settings SET processing_enabled = true WHERE id = 1;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $worker$
DECLARE
  claimed record;
  cron_id uuid;
  modified uuid;
  old_id constant uuid := '05300000-0000-4000-8000-000000000002';
  pending_id constant uuid := '05300000-0000-4000-8000-000000000001';
  recurring_id constant uuid := '05300000-0000-4000-8000-000000000003';
  failed_id constant uuid := '05300000-0000-4000-8000-000000000004';
  running_recurring_id constant uuid := '05300000-0000-4000-8000-000000000006';
BEGIN
  -- Simulate a mismatched legacy claim. Actual selected role controls RLS.
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF EXISTS (SELECT id FROM public.job_worker_runs WHERE id = '05300000-0000-4000-8000-000000000011')
    OR NOT EXISTS (SELECT id FROM public.job_worker_runs WHERE id = '05300000-0000-4000-8000-000000000012')
  THEN
    RAISE EXCEPTION 'Cron diagnostics do not honor the effective role';
  END IF;
  INSERT INTO public.job_worker_runs(source, started_at, http_method, user_agent)
    VALUES ('vercel_cron_secret', now(), 'GET', 'fixture') RETURNING id INTO cron_id;
  UPDATE public.job_worker_runs SET status = 'ok', processed = 1, completed_at = now()
    WHERE id = cron_id RETURNING id INTO modified;
  IF modified IS DISTINCT FROM cron_id THEN RAISE EXCEPTION 'Cron diagnostics could not settle'; END IF;
  UPDATE public.job_worker_runs SET status = 'forbidden' WHERE id = '05300000-0000-4000-8000-000000000011';
  IF FOUND THEN RAISE EXCEPTION 'Cron role modified manual diagnostics'; END IF;
  BEGIN
    INSERT INTO public.job_worker_runs(source) VALUES ('admin_manual');
    RAISE EXCEPTION 'Cron role created manual diagnostics';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.job_worker_runs SET source = 'admin_manual' WHERE id = cron_id;
    RAISE EXCEPTION 'Cron role rewrote provenance';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  SELECT * INTO STRICT claimed FROM public.job_worker_claim(1);
  IF claimed.id IS DISTINCT FROM old_id OR claimed.attempts IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'The fixed lease did not reclaim the correct fixture';
  END IF;
  BEGIN
    PERFORM public.job_worker_succeed(old_id, 2, NULL);
    RAISE EXCEPTION 'A stale claim settled a reclaimed job';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    PERFORM public.job_worker_fail(pending_id, 0, 'fixture', NULL);
    RAISE EXCEPTION 'A pending job was settled without a claim';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  SELECT * INTO STRICT claimed FROM public.job_worker_succeed(old_id, 3, '{"fixture":true}'::jsonb);
  IF claimed.status IS DISTINCT FROM 'succeeded'
    OR claimed.output IS DISTINCT FROM '{"fixture":true}'::jsonb
    OR NOT public.job_worker_prune_succeeded(old_id)
    OR public.job_worker_prune_succeeded(old_id)
    OR public.job_worker_prune_succeeded(pending_id)
    OR public.job_worker_prune_succeeded(failed_id)
    OR public.job_worker_prune_succeeded(recurring_id)
  THEN
    RAISE EXCEPTION 'Scoped prune removed an ineligible row or did not prune the completed one';
  END IF;

  SELECT * INTO STRICT claimed FROM public.job_worker_claim(1);
  IF claimed.id IS DISTINCT FROM pending_id OR claimed.attempts IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'The fixed lease reclaimed a recent running job or missed a pending job';
  END IF;
  SELECT * INTO STRICT claimed FROM public.job_worker_fail(pending_id, 1, 'fixture', 60000);
  IF claimed.status IS DISTINCT FROM 'pending' OR claimed.run_at <= now() THEN
    RAISE EXCEPTION 'Scoped retry did not preserve the legacy retry transition';
  END IF;
  SELECT * INTO STRICT claimed FROM public.job_worker_succeed(running_recurring_id, 3, NULL);
  IF claimed.status IS DISTINCT FROM 'pending' OR public.job_worker_prune_succeeded(running_recurring_id) THEN
    RAISE EXCEPTION 'A recurring job did not re-pend or was pruned';
  END IF;
END;
$worker$;

SET LOCAL ROLE coach_admin;
DO $manual$
DECLARE
  manual_id uuid;
  modified uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF NOT EXISTS (SELECT id FROM public.job_worker_runs WHERE id = '05300000-0000-4000-8000-000000000011')
    OR EXISTS (SELECT id FROM public.job_worker_runs WHERE id = '05300000-0000-4000-8000-000000000012')
  THEN
    RAISE EXCEPTION 'Manual diagnostics do not honor the effective role';
  END IF;
  INSERT INTO public.job_worker_runs(source, started_at, http_method, user_agent)
    VALUES ('admin_manual', now(), 'POST', 'fixture') RETURNING id INTO manual_id;
  UPDATE public.job_worker_runs SET status = 'ok', completed_at = now(), processed = 0
    WHERE id = manual_id RETURNING id INTO modified;
  IF modified IS DISTINCT FROM manual_id THEN RAISE EXCEPTION 'Manual diagnostics could not settle'; END IF;
  BEGIN
    INSERT INTO public.job_worker_runs(source) VALUES ('vercel_cron_secret');
    RAISE EXCEPTION 'Manual role created cron diagnostics';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.job_worker_claim(1);
    RAISE EXCEPTION 'Manual diagnostics role claimed jobs directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$manual$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
DELETE FROM public.job_queue_settings WHERE id = 1;
SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $missing$
BEGIN
  IF EXISTS (SELECT FROM public.job_worker_claim(1)) THEN RAISE EXCEPTION 'Missing pause row allowed a claim'; END IF;
END;
$missing$;
ROLLBACK;
\endif
\endif
