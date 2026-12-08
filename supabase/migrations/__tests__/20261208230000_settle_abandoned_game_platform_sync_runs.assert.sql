-- Runs after the fixture and the migration, inside one rolled-back transaction.
DO $assert$
DECLARE
  settled_message constant text := 'Abandoned: the run never recorded an outcome (settled 2026-12-08)';
  matched integer;
BEGIN
  -- Old 'running' rows are settled as failed, with no completion time.
  SELECT count(*) INTO matched
  FROM public.game_platform_sync_runs
  WHERE id IN ('00000000-0000-4000-8000-000000002301', '00000000-0000-4000-8000-000000002302')
    AND status = 'failed' AND error_message = settled_message AND completed_at IS NULL;
  IF matched <> 2 THEN
    RAISE EXCEPTION 'expected 2 old running rows settled as failed, found %', matched;
  END IF;

  -- A run started on or after the cut-off is left alone.
  PERFORM 1 FROM public.game_platform_sync_runs
  WHERE id = '00000000-0000-4000-8000-000000002303' AND status = 'running' AND error_message IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a running row at the cut-off was changed';
  END IF;

  -- Completed rows are untouched.
  PERFORM 1 FROM public.game_platform_sync_runs
  WHERE id = '00000000-0000-4000-8000-000000002304' AND status = 'completed'
    AND completed_at = TIMESTAMPTZ '2026-01-15 11:02:00+00' AND error_message IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a completed row was changed';
  END IF;

  -- A row that already failed keeps its own error.
  PERFORM 1 FROM public.game_platform_sync_runs
  WHERE id = '00000000-0000-4000-8000-000000002305' AND status = 'failed'
    AND error_message = 'fixture original error';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'an already failed row was changed';
  END IF;

  -- No old row is left running.
  SELECT count(*) INTO matched
  FROM public.game_platform_sync_runs
  WHERE status = 'running' AND started_at < TIMESTAMPTZ '2026-12-01 00:00:00+00';
  IF matched <> 0 THEN
    RAISE EXCEPTION '% old rows are still running', matched;
  END IF;
END
$assert$;
