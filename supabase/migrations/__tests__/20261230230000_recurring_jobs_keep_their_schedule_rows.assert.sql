-- Runs after the fixture and the migration, inside one rolled-back transaction.
DO $assert$
DECLARE
  wrong text;
BEGIN
  SELECT string_agg(job.task_type || ' at ' || job.run_at, ', ') INTO wrong
  FROM public.job_queue AS job
  JOIN (VALUES
    -- One interval after the last run, on the five-minute worker tick that ran it.
    ('fixture_weekly', TIMESTAMPTZ '2027-01-04 20:25:00+00'),
    ('fixture_quarter_hour', TIMESTAMPTZ '2026-12-30 20:50:00+00'),
    -- Left alone.
    ('fixture_never_run', TIMESTAMPTZ '2027-01-05 17:02:30+00'),
    ('fixture_cancelled', TIMESTAMPTZ '2026-12-01 10:00:08+00'),
    ('fixture_one_time', TIMESTAMPTZ '2026-12-30 20:41:07+00')
  ) AS expected (task_type, run_at) USING (task_type)
  WHERE job.run_at <> expected.run_at;
  IF wrong IS NOT NULL THEN
    RAISE EXCEPTION 'Existing jobs have the wrong next run: %', wrong;
  END IF;
END
$assert$;
