-- Recurring jobs ran late because each next run counted from when the last one finished.
-- The worker ticks every five minutes. A run finished a few seconds after its tick, so the tick
-- one interval later arrived just before the job was due and the job waited for the one after:
-- a 15-minute job ran every 20 minutes and a 5-minute job mostly every 10.
--
-- run_at now holds the next run of every job. For a recurring job:
--   * the claim follows run_at alone; last_run_at only records when the job last ran;
--   * a finished run moves run_at to the first slot after now, counted in whole intervals from the
--     slot just served, so runs missed in a pause or outage are skipped;
--   * slots sit on five-minute marks, because the worker ticks a few seconds after each mark;
--   * a retry delay, or an admin's retry, sets run_at and the schedule continues from there.
--     Both were ignored before: the claim looked only at last_run_at.
-- One-time jobs are unchanged.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.job_queue_claim(
  p_limit integer DEFAULT 5,
  p_stale_after interval DEFAULT interval '30 minutes'
)
RETURNS SETOF public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_stale_cutoff timestamptz := now() - p_stale_after;
  v_stale_ids uuid[];
  v_recurring_ids uuid[];
  v_regular_ids uuid[];
  v_remaining_limit integer;
BEGIN
  IF p_limit = 0 THEN
    RETURN;
  END IF;

  WITH exhausted AS (
    SELECT id FROM public.job_queue
    WHERE status = 'running' AND updated_at < v_stale_cutoff
      AND is_recurring = false AND attempts >= max_attempts
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.job_queue AS job
  SET status = 'failed',
      last_error = 'reclaimed stale running job: attempts exhausted',
      completed_at = now(), updated_at = now()
  FROM exhausted WHERE job.id = exhausted.id;

  WITH stale_to_claim AS (
    SELECT id FROM public.job_queue
    WHERE status = 'running' AND updated_at < v_stale_cutoff
      AND (is_recurring = true OR attempts < max_attempts)
    ORDER BY updated_at, id LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), updated_stale AS (
    UPDATE public.job_queue AS job
    SET status = 'running', attempts = job.attempts + 1, updated_at = now()
    FROM stale_to_claim WHERE job.id = stale_to_claim.id
    RETURNING job.id
  )
  SELECT array_agg(id) INTO v_stale_ids FROM updated_stale;

  v_remaining_limit := p_limit - coalesce(cardinality(v_stale_ids), 0);

  WITH recurring_to_claim AS (
    SELECT id FROM public.job_queue
    WHERE is_recurring = true AND status = 'pending' AND run_at <= now()
      AND (expires_at IS NULL OR expires_at > now())
    ORDER BY run_at LIMIT v_remaining_limit FOR UPDATE SKIP LOCKED
  ), updated_recurring AS (
    UPDATE public.job_queue
    SET status = 'running', attempts = attempts + 1, updated_at = now()
    WHERE id IN (SELECT id FROM recurring_to_claim)
    RETURNING id
  )
  SELECT array_agg(id) INTO v_recurring_ids FROM updated_recurring;

  v_remaining_limit := v_remaining_limit - coalesce(cardinality(v_recurring_ids), 0);

  IF v_remaining_limit > 0 THEN
    WITH regular_to_claim AS (
      SELECT id FROM public.job_queue
      WHERE is_recurring = false AND status = 'pending' AND run_at <= now()
        AND id != ALL(coalesce(v_recurring_ids, ARRAY[]::uuid[]))
      ORDER BY run_at LIMIT v_remaining_limit FOR UPDATE SKIP LOCKED
    ), updated_regular AS (
      UPDATE public.job_queue
      SET status = 'running', attempts = attempts + 1, updated_at = now()
      WHERE id IN (SELECT id FROM regular_to_claim)
      RETURNING id
    )
    SELECT array_agg(id) INTO v_regular_ids FROM updated_regular;
  END IF;

  RETURN QUERY
  SELECT * FROM public.job_queue
  WHERE id = ANY(
    coalesce(v_stale_ids, ARRAY[]::uuid[])
    || coalesce(v_recurring_ids, ARRAY[]::uuid[])
    || coalesce(v_regular_ids, ARRAY[]::uuid[]));
END;
$function$;

CREATE OR REPLACE FUNCTION public.job_queue_mark_succeeded(p_job_id uuid, p_output jsonb DEFAULT NULL)
RETURNS public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_job public.job_queue;
BEGIN
  UPDATE public.job_queue
  SET
    status = CASE WHEN is_recurring THEN 'pending' ELSE 'succeeded' END,
    -- The first slot after now. The same rule is in job_queue_mark_failed.
    run_at = CASE
      WHEN is_recurring THEN
        date_bin(make_interval(mins => recurrence_interval_minutes), now(),
          date_bin('5 minutes', run_at, TIMESTAMPTZ '2000-01-01 00:00:00+00'))
        + make_interval(mins => recurrence_interval_minutes)
      ELSE run_at
    END,
    last_run_at = CASE WHEN is_recurring THEN now() END,
    output = p_output,
    last_error = NULL,
    updated_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_job;

  RETURN v_job;
END;
$function$;

CREATE OR REPLACE FUNCTION public.job_queue_mark_failed(p_job_id uuid, p_error text, p_retry_in_ms integer DEFAULT NULL)
RETURNS public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_job public.job_queue;
  v_should_retry boolean;
BEGIN
  SELECT * INTO v_job FROM public.job_queue WHERE id = p_job_id;

  -- Recurring jobs always go back to pending. One-time jobs do so only when the handler
  -- asked for a retry and attempts remain.
  v_should_retry := v_job.is_recurring OR (v_job.attempts < v_job.max_attempts AND p_retry_in_ms IS NOT NULL);

  UPDATE public.job_queue
  SET
    status = CASE WHEN v_should_retry THEN 'pending' ELSE 'failed' END,
    run_at = CASE
      WHEN v_should_retry AND p_retry_in_ms IS NOT NULL THEN now() + p_retry_in_ms * interval '1 millisecond'
      -- The first slot after now. The same rule is in job_queue_mark_succeeded.
      WHEN is_recurring THEN
        date_bin(make_interval(mins => recurrence_interval_minutes), now(),
          date_bin('5 minutes', run_at, TIMESTAMPTZ '2000-01-01 00:00:00+00'))
        + make_interval(mins => recurrence_interval_minutes)
      ELSE run_at
    END,
    last_run_at = CASE WHEN is_recurring THEN now() END,
    last_error = p_error,
    updated_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_job;

  RETURN v_job;
END;
$function$;

-- run_at of a job that has already run still holds its last slot. Move it one interval past the
-- tick that last ran it, which is when the job is due today, less the few seconds of drift.
UPDATE public.job_queue
SET run_at = date_bin('5 minutes', last_run_at, TIMESTAMPTZ '2000-01-01 00:00:00+00')
  + make_interval(mins => recurrence_interval_minutes)
WHERE is_recurring AND status IN ('pending', 'running') AND last_run_at IS NOT NULL;

COMMIT;
