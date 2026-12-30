-- Test only on a disposable database. The fixtures roll back.
-- now() is fixed inside a transaction, so every case is built relative to it.
-- The worker ticks a few seconds after each five-minute mark: `slot` is the mark just passed.
BEGIN;

CREATE FUNCTION pg_temp.add_job(
  p_run_at timestamptz, p_minutes integer, p_status text DEFAULT 'running',
  p_last_run_at timestamptz DEFAULT NULL, p_expires_at timestamptz DEFAULT NULL,
  p_updated_at timestamptz DEFAULT now(), p_attempts integer DEFAULT 1
) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.job_queue (task_type, status, run_at, is_recurring, recurrence_interval_minutes,
    last_run_at, expires_at, updated_at, attempts, max_attempts)
  VALUES ('fixture_schedule', p_status, p_run_at, p_minutes IS NOT NULL, p_minutes,
    p_last_run_at, p_expires_at, p_updated_at, p_attempts, 5)
  RETURNING id
$$;

CREATE FUNCTION pg_temp.check_that(p_ok boolean, p_message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN RAISE EXCEPTION '%', p_message; END IF;
END
$$;

DO $assert$
DECLARE
  slot constant timestamptz := date_bin('5 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00');
  job public.job_queue;
BEGIN
  -- A finished run is next due one interval after its slot, not after its completion.
  job := public.job_queue_mark_succeeded(pg_temp.add_job(slot, 15), '{"done":true}');
  PERFORM pg_temp.check_that(job.run_at = slot + interval '15 minutes',
    'A 15-minute job drifted from its schedule');
  PERFORM pg_temp.check_that(job.status = 'pending' AND job.last_run_at = now()
    AND job.last_error IS NULL AND job.output = '{"done":true}', 'A finished recurring job was recorded wrongly');

  job := public.job_queue_mark_succeeded(pg_temp.add_job(slot, 5), NULL);
  PERFORM pg_temp.check_that(job.run_at = slot + interval '5 minutes', 'A 5-minute job missed the next tick');

  -- A start time a few seconds past the mark would otherwise fall just after each tick.
  job := public.job_queue_mark_succeeded(
    pg_temp.add_job(slot - interval '15 minutes' + interval '9.4 seconds', 15), NULL);
  PERFORM pg_temp.check_that(job.run_at = slot + interval '15 minutes', 'An off-tick start time was not aligned');

  -- Slots missed in an outage are skipped, so there is one next run and it is ahead.
  job := public.job_queue_mark_succeeded(pg_temp.add_job(slot - interval '10 hours 5 minutes', 15), NULL);
  PERFORM pg_temp.check_that(job.run_at = slot + interval '10 minutes', 'Missed runs were not skipped on schedule');

  -- A weekly job that ran a day late keeps its day and time.
  job := public.job_queue_mark_succeeded(pg_temp.add_job(slot - interval '1 day', 10080), NULL);
  PERFORM pg_temp.check_that(job.run_at = slot + interval '6 days', 'A late weekly job lost its day and time');

  -- A failure without a retry delay waits for the next slot, on a first run too.
  job := public.job_queue_mark_failed(
    p_job_id => pg_temp.add_job(slot, 15), p_error => 'fixture failure', p_retry_in_ms => NULL);
  PERFORM pg_temp.check_that(job.run_at = slot + interval '15 minutes' AND job.status = 'pending'
    AND job.last_run_at = now() AND job.last_error = 'fixture failure', 'A failed recurring job lost its schedule');

  -- A failure with a retry delay runs again after the delay.
  job := public.job_queue_mark_failed(
    p_job_id => pg_temp.add_job(slot, 10080), p_error => 'fixture failure', p_retry_in_ms => 60000);
  PERFORM pg_temp.check_that(job.run_at = now() + interval '1 minute' AND job.status = 'pending',
    'A retry delay was not recorded');
END
$assert$;

DELETE FROM public.job_queue WHERE task_type = 'fixture_schedule';

-- The claim follows run_at alone, as the worker role.
DO $assert$
DECLARE
  slot constant timestamptz := date_bin('5 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00');
  due uuid := pg_temp.add_job(slot, 15, 'pending', slot - interval '15 minutes' + interval '12 seconds');
  retried uuid := pg_temp.add_job(now(), 10080, 'pending', now() - interval '1 minute');
  stale uuid := pg_temp.add_job(slot - interval '1 hour', 15, 'running', slot - interval '3 hours', NULL,
    now() - interval '45 minutes');
  waiting uuid := pg_temp.add_job(now() + interval '1 minute', 15, 'pending', now() - interval '1 day');
  expired uuid := pg_temp.add_job(slot, 15, 'pending', NULL, now() - interval '1 minute');
  once uuid := pg_temp.add_job(now() - interval '1 minute', NULL, 'pending');
  once_later uuid := pg_temp.add_job(now() + interval '1 hour', NULL, 'pending');
  claimed uuid[];
BEGIN
  SET LOCAL ROLE coach_app;
  SELECT array_agg(id) INTO claimed FROM public.job_queue_claim(50);
  RESET ROLE;

  PERFORM pg_temp.check_that(due = ANY (claimed), 'A due recurring job was not claimed at its slot');
  PERFORM pg_temp.check_that(retried = ANY (claimed), 'A retried recurring job was not claimed');
  PERFORM pg_temp.check_that(stale = ANY (claimed), 'A stale recurring job was not reclaimed');
  PERFORM pg_temp.check_that(once = ANY (claimed), 'A due one-time job was not claimed');
  PERFORM pg_temp.check_that(waiting <> ALL (claimed), 'A recurring job was claimed before its run_at');
  PERFORM pg_temp.check_that(expired <> ALL (claimed), 'An expired recurring job was claimed');
  PERFORM pg_temp.check_that(once_later <> ALL (claimed), 'A future one-time job was claimed');

  -- A claimed job keeps the slot it is serving.
  PERFORM pg_temp.check_that((SELECT run_at = slot AND status = 'running' AND attempts = 2
    FROM public.job_queue WHERE id = due), 'Claiming moved a recurring job off its slot');
  PERFORM pg_temp.check_that((SELECT run_at = slot - interval '1 hour' AND attempts = 2
    FROM public.job_queue WHERE id = stale), 'Reclaiming moved a stale recurring job off its slot');
END
$assert$;

-- One-time jobs keep their rules.
DO $assert$
DECLARE
  started constant timestamptz := now() - interval '1 minute';
  job public.job_queue;
BEGIN
  job := public.job_queue_mark_succeeded(pg_temp.add_job(started, NULL), NULL);
  PERFORM pg_temp.check_that(job.status = 'succeeded' AND job.run_at = started AND job.last_run_at IS NULL,
    'A finished one-time job changed');
  job := public.job_queue_mark_failed(
    p_job_id => pg_temp.add_job(started, NULL), p_error => 'fixture failure', p_retry_in_ms => 60000);
  PERFORM pg_temp.check_that(job.status = 'pending' AND job.run_at = now() + interval '1 minute',
    'A one-time retry changed');
  job := public.job_queue_mark_failed(
    p_job_id => pg_temp.add_job(started, NULL), p_error => 'fixture failure', p_retry_in_ms => NULL);
  PERFORM pg_temp.check_that(job.status = 'failed' AND job.run_at = started, 'A one-time failure changed');
  job := public.job_queue_mark_failed(
    p_job_id => pg_temp.add_job(started, NULL, p_attempts => 5), p_error => 'fixture failure', p_retry_in_ms => 60000);
  PERFORM pg_temp.check_that(job.status = 'failed', 'An exhausted one-time job was retried');
END
$assert$;

-- Only the two worker roles can run the queue, and each function pins its search path.
DO $assert$
DECLARE
  worker_function regprocedure;
BEGIN
  FOREACH worker_function IN ARRAY ARRAY[
    'public.job_queue_claim(integer, interval)',
    'public.job_queue_mark_succeeded(uuid, jsonb)',
    'public.job_queue_mark_failed(uuid, text, integer)'
  ]::regprocedure[] LOOP
    PERFORM pg_temp.check_that((SELECT array_agg(grantee::regrole::text ORDER BY grantee::regrole::text)
        = ARRAY['coach_admin', 'coach_app', 'postgres']
      FROM pg_proc, aclexplode(proacl) WHERE oid = worker_function),
      worker_function || ' has the wrong callers');
    PERFORM pg_temp.check_that((SELECT prosecdef AND proconfig = ARRAY['search_path=pg_catalog, public, pg_temp']
      FROM pg_proc WHERE oid = worker_function), worker_function || ' does not pin its search path');
  END LOOP;
END
$assert$;

ROLLBACK;
