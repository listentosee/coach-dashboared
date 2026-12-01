-- Use a schema-only dev branch. The synthetic queue rows roll back.
BEGIN;

DO $$
DECLARE
  v_stale_recurring uuid := gen_random_uuid();
  v_stale_regular uuid := gen_random_uuid();
  v_stale_exhausted uuid := gen_random_uuid();
  v_fresh_running uuid := gen_random_uuid();
  v_pending_recurring uuid := gen_random_uuid();
  v_pending_regular uuid := gen_random_uuid();
  v_pending_future uuid := gen_random_uuid();
  v_claimed uuid[];
BEGIN
  IF EXISTS (SELECT FROM public.job_queue) THEN
    RAISE EXCEPTION 'Stale-reclaim assertions require an empty queue on a dev branch';
  END IF;

  INSERT INTO public.job_queue (
    id, task_type, status, attempts, max_attempts, is_recurring,
    recurrence_interval_minutes, last_run_at, run_at, updated_at
  )
  VALUES
    (v_stale_recurring, 'fixture_stale_recurring', 'running', 4, 2, true, 20,
     now() - interval '2 hours', now() - interval '2 hours', now() - interval '75 minutes'),
    (v_stale_regular, 'fixture_stale_regular', 'running', 1, 3, false, NULL,
     NULL, now() - interval '1 hour', now() - interval '60 minutes'),
    (v_stale_exhausted, 'fixture_stale_exhausted', 'running', 3, 3, false, NULL,
     NULL, now() - interval '1 hour', now() - interval '60 minutes'),
    (v_fresh_running, 'fixture_fresh_running', 'running', 1, 3, false, NULL,
     NULL, now(), now()),
    (v_pending_recurring, 'fixture_pending_recurring', 'pending', 0, 3, true, 15,
     NULL, now() - interval '1 minute', now()),
    (v_pending_regular, 'fixture_pending_regular', 'pending', 0, 3, false, NULL,
     NULL, now() - interval '1 minute', now()),
    (v_pending_future, 'fixture_pending_future', 'pending', 0, 3, false, NULL,
     NULL, now() + interval '1 hour', now());

  SELECT array_agg(id) INTO v_claimed FROM public.job_queue_claim(p_limit => 1);
  IF v_claimed IS DISTINCT FROM ARRAY[v_stale_recurring] THEN
    RAISE EXCEPTION 'Default one-argument call must reclaim one stale recurring job within the limit';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.job_queue WHERE id = v_stale_recurring AND status = 'running'
      AND attempts = 5 AND updated_at = now() AND run_at = now() - interval '100 minutes'
  ) THEN
    RAISE EXCEPTION 'Stale recurring job was not re-claimed and rescheduled';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.job_queue WHERE id = v_stale_exhausted AND status = 'failed'
      AND last_error = 'reclaimed stale running job: attempts exhausted' AND completed_at = now()
  ) THEN
    RAISE EXCEPTION 'Stale exhausted one-time job was not failed';
  END IF;

  SELECT array_agg(id) INTO v_claimed
  FROM public.job_queue_claim(p_limit => 2, p_stale_after => interval '45 minutes');
  IF cardinality(v_claimed) IS DISTINCT FROM 2 OR NOT (
    v_claimed @> ARRAY[v_stale_regular, v_pending_recurring]
  ) THEN
    RAISE EXCEPTION 'Stale and pending jobs must share the batch limit with pending recurring priority';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.job_queue WHERE id = v_stale_regular AND status = 'running'
      AND attempts = 2 AND updated_at = now()
  ) THEN
    RAISE EXCEPTION 'Stale one-time job with retries remaining was not re-claimed';
  END IF;

  SELECT array_agg(id) INTO v_claimed FROM public.job_queue_claim();
  IF v_claimed IS DISTINCT FROM ARRAY[v_pending_regular] THEN
    RAISE EXCEPTION 'Default call must still claim a due regular pending job';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.job_queue WHERE id = v_fresh_running AND status = 'running'
      AND attempts = 1 AND updated_at = now()
  ) OR NOT EXISTS (
    SELECT 1 FROM public.job_queue WHERE id = v_pending_future AND status = 'pending' AND attempts = 0
  ) THEN
    RAISE EXCEPTION 'A healthy running job or a future pending job was changed';
  END IF;

  IF to_regprocedure('public.job_queue_claim(integer)') IS NOT NULL
     OR has_function_privilege('anon', 'public.job_queue_claim(integer, interval)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.job_queue_claim(integer, interval)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.job_queue_claim(integer, interval)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Expected one worker-only claim RPC with default arguments';
  END IF;
END
$$;

ROLLBACK;
