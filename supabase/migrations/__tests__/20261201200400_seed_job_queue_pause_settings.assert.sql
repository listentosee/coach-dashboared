-- Run on a disposable or preview database after the queue pause readiness migration.
-- The stored pause state and fixture changes roll back.
BEGIN;

DO $$
DECLARE
  is_enabled boolean;
  reason text;
BEGIN
  IF NOT pg_catalog.has_table_privilege('service_role', 'public.job_queue_settings', 'SELECT') THEN
    RAISE EXCEPTION 'The worker lacks SELECT on queue pause settings';
  END IF;

  IF (SELECT count(*) FROM public.job_queue_settings) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.job_queue_settings WHERE id = 1)
  THEN
    RAISE EXCEPTION 'Expected the single queue pause settings row with id 1';
  END IF;

  SET LOCAL ROLE service_role;
  SELECT processing_enabled, paused_reason INTO is_enabled, reason
  FROM public.job_queue_settings WHERE id = 1;
  IF NOT FOUND OR is_enabled IS NULL THEN
    RAISE EXCEPTION 'The worker could not read the queue pause state';
  END IF;
  RESET ROLE;

  UPDATE public.job_queue_settings
  SET processing_enabled = false, paused_reason = 'Fixture queue pause'
  WHERE id = 1;

  -- Exercise the migration's conflict behavior while retaining the rollback boundary.
  INSERT INTO public.job_queue_settings (id, processing_enabled)
  VALUES (1, true)
  ON CONFLICT (id) DO NOTHING;

  SET LOCAL ROLE service_role;
  SELECT processing_enabled, paused_reason INTO is_enabled, reason
  FROM public.job_queue_settings WHERE id = 1;
  IF NOT FOUND OR is_enabled IS DISTINCT FROM false OR reason IS DISTINCT FROM 'Fixture queue pause' THEN
    RAISE EXCEPTION 'Replaying the singleton seed changed an explicit pause';
  END IF;
  RESET ROLE;
END $$;

ROLLBACK;
