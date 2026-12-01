BEGIN;

-- Replace the old signature so one-argument RPC calls have a single match.
DROP FUNCTION IF EXISTS public.job_queue_claim(integer);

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

  -- Exhausted one-time jobs are terminal and do not consume a worker slot.
  WITH exhausted AS (
    SELECT id
    FROM public.job_queue
    WHERE status = 'running'
      AND updated_at < v_stale_cutoff
      AND is_recurring = false
      AND attempts >= max_attempts
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.job_queue AS job
  SET status = 'failed',
      last_error = 'reclaimed stale running job: attempts exhausted',
      completed_at = now(),
      updated_at = now()
  FROM exhausted
  WHERE job.id = exhausted.id;

  WITH stale_to_claim AS (
    SELECT id
    FROM public.job_queue
    WHERE status = 'running'
      AND updated_at < v_stale_cutoff
      AND (is_recurring = true OR attempts < max_attempts)
    ORDER BY updated_at, id
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ), updated_stale AS (
    UPDATE public.job_queue AS job
    SET run_at = CASE
          WHEN job.is_recurring AND job.last_run_at IS NOT NULL
            THEN job.last_run_at + (job.recurrence_interval_minutes || ' minutes')::interval
          ELSE job.run_at
        END,
        status = 'running',
        attempts = job.attempts + 1,
        updated_at = now()
    FROM stale_to_claim
    WHERE job.id = stale_to_claim.id
    RETURNING job.id
  )
  SELECT array_agg(id) INTO v_stale_ids FROM updated_stale;

  v_remaining_limit := p_limit - coalesce(cardinality(v_stale_ids), 0);

  -- Preserve the existing priority and eligibility for pending recurring jobs.
  WITH recurring_to_claim AS (
    SELECT id
    FROM public.job_queue
    WHERE is_recurring = true
      AND status = 'pending'
      AND (expires_at IS NULL OR expires_at > now())
      AND (
        (last_run_at IS NULL AND run_at <= now())
        OR (last_run_at IS NOT NULL AND last_run_at + (recurrence_interval_minutes || ' minutes')::interval <= now())
      )
    ORDER BY run_at
    LIMIT v_remaining_limit
    FOR UPDATE SKIP LOCKED
  ), updated_recurring AS (
    UPDATE public.job_queue
    SET run_at = CASE
          WHEN last_run_at IS NULL THEN run_at
          ELSE last_run_at + (recurrence_interval_minutes || ' minutes')::interval
        END,
        status = 'running',
        attempts = attempts + 1,
        updated_at = now()
    WHERE id IN (SELECT id FROM recurring_to_claim)
    RETURNING id
  )
  SELECT array_agg(id) INTO v_recurring_ids FROM updated_recurring;

  v_remaining_limit := v_remaining_limit - coalesce(cardinality(v_recurring_ids), 0);

  IF v_remaining_limit > 0 THEN
    WITH regular_to_claim AS (
      SELECT id
      FROM public.job_queue
      WHERE is_recurring = false
        AND status = 'pending'
        AND run_at <= now()
        AND id != ALL(coalesce(v_recurring_ids, ARRAY[]::uuid[]))
      ORDER BY run_at
      LIMIT v_remaining_limit
      FOR UPDATE SKIP LOCKED
    ), updated_regular AS (
      UPDATE public.job_queue
      SET status = 'running',
          attempts = attempts + 1,
          updated_at = now()
      WHERE id IN (SELECT id FROM regular_to_claim)
      RETURNING id
    )
    SELECT array_agg(id) INTO v_regular_ids FROM updated_regular;
  END IF;

  RETURN QUERY
  SELECT *
  FROM public.job_queue
  WHERE id = ANY(
    coalesce(v_stale_ids, ARRAY[]::uuid[])
    || coalesce(v_recurring_ids, ARRAY[]::uuid[])
    || coalesce(v_regular_ids, ARRAY[]::uuid[])
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.job_queue_claim(integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_queue_claim(integer, interval) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
