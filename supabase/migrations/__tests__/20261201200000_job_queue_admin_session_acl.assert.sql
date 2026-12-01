-- Use only on a disposable replay or PR preview. All fixtures roll back.
BEGIN;

DO $$
DECLARE
  admin_id uuid := gen_random_uuid();
  coach_id uuid := gen_random_uuid();
  other_coach_id uuid := gen_random_uuid();
  pending_id uuid := gen_random_uuid();
  running_id uuid := gen_random_uuid();
  worker_run_id uuid := gen_random_uuid();
  sync_run_id uuid := gen_random_uuid();
  target_table text;
  changed_count integer;
  changed_at timestamptz;
BEGIN
  FOREACH target_table IN ARRAY ARRAY[
    'public.job_queue', 'public.job_queue_settings',
    'public.job_worker_runs', 'public.game_platform_sync_runs'
  ] LOOP
    IF NOT pg_catalog.has_table_privilege('authenticated', target_table, 'SELECT') THEN
      RAISE EXCEPTION 'Missing authenticated SELECT on %', target_table;
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = target_table::regclass) THEN
      RAISE EXCEPTION 'Expected RLS on %', target_table;
    END IF;
  END LOOP;

  IF pg_catalog.has_table_privilege('authenticated', 'public.job_queue_settings', 'UPDATE')
    OR pg_catalog.has_column_privilege('authenticated', 'public.job_queue_settings', 'id', 'UPDATE')
    OR pg_catalog.has_column_privilege('authenticated', 'public.job_queue_settings', 'updated_at', 'UPDATE')
    OR NOT pg_catalog.has_column_privilege('authenticated', 'public.job_queue_settings', 'processing_enabled', 'UPDATE')
    OR NOT pg_catalog.has_column_privilege('authenticated', 'public.job_queue_settings', 'paused_reason', 'UPDATE')
  THEN
    RAISE EXCEPTION 'Settings updates must be limited to the two operator controls';
  END IF;

  IF NOT pg_catalog.has_function_privilege('service_role', 'public.job_queue_claim(integer, interval)', 'EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated', 'public.job_queue_claim(integer, interval)', 'EXECUTE')
    OR pg_catalog.has_function_privilege('anon', 'public.job_queue_claim(integer, interval)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'The queue claim must remain available to the separate worker role only';
  END IF;

  INSERT INTO auth.users (id) VALUES (admin_id), (coach_id), (other_coach_id);
  INSERT INTO public.profiles (id, email, role, full_name, first_name, last_name, school_name)
  VALUES
    (admin_id, admin_id::text || '@queue.invalid', 'admin', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture School'),
    (coach_id, coach_id::text || '@queue.invalid', 'coach', 'Fixture Coach A', 'Fixture', 'Coach A', 'Fixture School'),
    (other_coach_id, other_coach_id::text || '@queue.invalid', 'coach', 'Fixture Coach B', 'Fixture', 'Coach B', 'Fixture School');

  INSERT INTO public.job_queue (id, task_type, status, run_at, payload)
  VALUES
    (pending_id, 'fixture_p5_pending', 'pending', now() - interval '1 day',
     pg_catalog.jsonb_build_object('coachId', coach_id)),
    (running_id, 'fixture_p5_running', 'running', now(),
     pg_catalog.jsonb_build_object('coachId', other_coach_id));
  INSERT INTO public.job_worker_runs (id, source, status, processed)
  VALUES (worker_run_id, 'admin_manual', 'ok', 2);
  INSERT INTO public.game_platform_sync_runs (id, status, competitors_synced)
  VALUES (sync_run_id, 'completed', 2);

  INSERT INTO public.job_queue_settings (id, processing_enabled, paused_reason, updated_at)
  VALUES (1, true, null, now() - interval '1 day')
  ON CONFLICT (id) DO UPDATE SET processing_enabled = true, paused_reason = null;

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', coach_id)::text, true
  );

  IF EXISTS (SELECT FROM public.job_queue WHERE id IN (pending_id, running_id))
    OR EXISTS (SELECT FROM public.job_queue_settings WHERE id = 1)
    OR EXISTS (SELECT FROM public.job_worker_runs WHERE id = worker_run_id)
    OR EXISTS (SELECT FROM public.game_platform_sync_runs WHERE id = sync_run_id)
  THEN
    RAISE EXCEPTION 'Coach must not see queue diagnostics or singleton settings';
  END IF;

  UPDATE public.job_queue_settings SET processing_enabled = false, paused_reason = 'Unexpected change' WHERE id = 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Coach must not update settings';
  END IF;

  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', admin_id)::text, true
  );
  IF (SELECT count(*) FROM public.job_queue WHERE id IN (pending_id, running_id)) <> 2
    OR NOT EXISTS (SELECT FROM public.job_queue_settings WHERE id = 1 AND processing_enabled)
    OR NOT EXISTS (SELECT FROM public.job_worker_runs WHERE id = worker_run_id AND processed = 2)
    OR NOT EXISTS (SELECT FROM public.game_platform_sync_runs WHERE id = sync_run_id AND competitors_synced = 2)
  THEN
    RAISE EXCEPTION 'Admin metrics must contain the nonempty synthetic fixtures';
  END IF;

  UPDATE public.job_queue_settings SET processing_enabled = false, paused_reason = 'Fixture pause'
  WHERE id = 1 RETURNING updated_at INTO changed_at;
  GET DIAGNOSTICS changed_count = ROW_COUNT;
  IF changed_count <> 1 OR changed_at IS DISTINCT FROM now()
    OR NOT EXISTS (
      SELECT FROM public.job_queue_settings
      WHERE id = 1 AND NOT processing_enabled AND paused_reason = 'Fixture pause'
    )
  THEN
    RAISE EXCEPTION 'Expected admin to pause the singleton and receive its trigger timestamp';
  END IF;

  UPDATE public.job_queue_settings SET processing_enabled = true, paused_reason = null WHERE id = 1;
  IF NOT FOUND OR NOT EXISTS (
    SELECT FROM public.job_queue_settings WHERE id = 1 AND processing_enabled AND paused_reason IS NULL
  )
  THEN
    RAISE EXCEPTION 'Expected admin to resume the singleton and clear the reason';
  END IF;

  BEGIN
    UPDATE public.job_queue_settings SET updated_at = now() WHERE id = 1;
    RAISE EXCEPTION 'Expected denied direct timestamp write';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  RESET ROLE;
END $$;

ROLLBACK;
