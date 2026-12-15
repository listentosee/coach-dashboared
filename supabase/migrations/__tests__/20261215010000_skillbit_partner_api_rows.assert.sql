-- Runs after the fixture and the migration, inside one rolled-back transaction.
DO $assert$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.game_platform_profiles
    WHERE competitor_id = 'b0000000-0000-4000-8000-000000015001'
      AND synced_user_id = 'b0000000-0000-4000-8000-000000015001'
      AND metactf_user_id IS NULL AND metactf_username IS NULL AND sync_error IS NULL AND status = 'pending'
  ) OR NOT EXISTS (
    SELECT FROM public.game_platform_sync_state
    WHERE synced_user_id = 'b0000000-0000-4000-8000-000000015001' AND last_odl_synced_at IS NULL
  ) OR NOT EXISTS (
    SELECT FROM public.game_platform_profiles
    WHERE coach_id = 'a0000000-0000-4000-8000-000000015001'
      AND metactf_user_id = 9002 AND metactf_username = 'fixture-coach' AND status = 'approved'
  ) OR NOT EXISTS (
    SELECT FROM public.game_platform_sync_state
    WHERE synced_user_id = 'a0000000-0000-4000-8000-000000015001'
      AND last_odl_synced_at = TIMESTAMPTZ '2026-11-01 10:00:00+00'
  ) THEN
    RAISE EXCEPTION 'Old student numbers were not cleared';
  END IF;

  IF (
    SELECT string_agg(task_type, ',' ORDER BY task_type) FROM public.job_queue
    WHERE payload = '{"fixture":15001}' AND status = 'pending' AND expires_at = TIMESTAMPTZ '2026-12-14 00:00:00+00'
  ) IS DISTINCT FROM 'game_platform_sync,game_platform_totals_sweep'
    OR (SELECT count(*) FROM public.job_queue WHERE payload = '{"fixture":15001}') <> 2 THEN
    RAISE EXCEPTION 'Job rows were not settled';
  END IF;
END;
$assert$;
