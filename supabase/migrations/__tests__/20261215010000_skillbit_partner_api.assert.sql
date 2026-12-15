\set ON_ERROR_STOP on
-- Run only on an isolated replay. The fixture rows are rolled back.
BEGIN;
DO $grants$
DECLARE
  other_role text;
  totals constant text := 'public.get_game_platform_totals(text[])';
BEGIN
  -- Scheduled jobs run as coach_app; the admin worker button runs the same jobs as coach_admin.
  IF NOT has_function_privilege('coach_app', totals, 'EXECUTE')
    OR NOT has_function_privilege('coach_admin', totals, 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected totals grant: a job role cannot run it';
  END IF;
  FOREACH other_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'coach_student', 'coach_ingress', 'coach_auth'] LOOP
    IF has_function_privilege(other_role, totals, 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected totals grant: %', other_role;
    END IF;
  END LOOP;

  IF (
    SELECT string_agg(attname, ',' ORDER BY attname) FROM pg_attribute
    WHERE attrelid = 'public.game_platform_stats'::regclass AND attnum > 0 AND NOT attisdropped
      AND has_column_privilege('coach_student', attrelid, attnum, 'SELECT')
  ) IS DISTINCT FROM 'challenges_completed,competitor_id,last_activity,total_score'
    OR has_any_column_privilege('coach_student', 'public.game_platform_stats', 'INSERT,UPDATE,REFERENCES')
    OR has_table_privilege('coach_student', 'public.game_platform_stats', 'DELETE,TRUNCATE,TRIGGER')
    OR has_any_column_privilege('coach_student', 'public.game_platform_challenge_solves', 'SELECT,INSERT,UPDATE') THEN
    RAISE EXCEPTION 'Unexpected student score grant';
  END IF;

  IF has_any_column_privilege('anon', 'public.game_platform_stats', 'SELECT,INSERT,UPDATE,REFERENCES')
    OR has_any_column_privilege('anon', 'public.game_platform_challenge_solves', 'SELECT,INSERT,UPDATE,REFERENCES')
    OR has_table_privilege('anon', 'public.game_platform_stats', 'DELETE,TRUNCATE,TRIGGER')
    OR has_table_privilege('anon', 'public.game_platform_challenge_solves', 'DELETE,TRUNCATE,TRIGGER') THEN
    RAISE EXCEPTION 'anon gained access';
  END IF;
END;
$grants$;

-- Skip unrelated triggers and references while the stats row is set.
SET LOCAL session_replication_role = replica;
INSERT INTO public.game_platform_stats (competitor_id, challenges_completed, total_score, last_activity)
VALUES ('b0000000-0000-4000-8000-000000015003', 7, 70, '2026-12-01 10:00:00+00');
SET LOCAL session_replication_role = origin;

SET LOCAL ROLE coach_app;
INSERT INTO public.game_platform_challenge_solves (synced_user_id, challenge_solve_id, challenge_points, source, event_key)
VALUES ('fixture-a', 101, 10, 'odl', ''), ('fixture-a', 101, 10, 'flash_ctf', 'e1'), ('fixture-a', 101, 10, 'flash_ctf', 'e2')
ON CONFLICT (synced_user_id, source, event_key, challenge_solve_id) DO UPDATE SET challenge_points = EXCLUDED.challenge_points;
DO $keys$
BEGIN
  IF (SELECT count(*) FROM public.game_platform_challenge_solves WHERE synced_user_id = 'fixture-a') <> 3 THEN
    RAISE EXCEPTION 'Solves from different sources collided';
  END IF;
  INSERT INTO public.game_platform_challenge_solves (synced_user_id, challenge_solve_id, challenge_points)
  VALUES ('fixture-a', 101, 25)
  ON CONFLICT (synced_user_id, source, event_key, challenge_solve_id) DO UPDATE SET challenge_points = EXCLUDED.challenge_points;
  IF (SELECT count(*) FROM public.game_platform_challenge_solves WHERE synced_user_id = 'fixture-a') <> 3
    OR NOT EXISTS (SELECT FROM public.game_platform_challenge_solves
      WHERE synced_user_id = 'fixture-a' AND source = 'odl' AND event_key = '' AND challenge_points = 25) THEN
    RAISE EXCEPTION 'A repeated solve was duplicated';
  END IF;
END;
$keys$;

INSERT INTO public.game_platform_challenge_solves (synced_user_id, challenge_solve_id, challenge_points, solved_at)
SELECT 'fixture-b', n, 2, TIMESTAMPTZ '2026-11-01 00:00:00+00' + n * interval '1 minute' FROM generate_series(1, 1001) AS n;
INSERT INTO public.game_platform_flash_ctf_events (synced_user_id, event_id, flash_ctf_name, challenges_solved, started_at)
VALUES ('fixture-b', 'e1', 'Fixture CTF', 3, '2026-11-20 15:00:00+00');
DO $totals$
DECLARE
  result record;
BEGIN
  SELECT * INTO STRICT result FROM public.get_game_platform_totals(ARRAY['fixture-b', 'fixture-b']);
  IF (result.synced_user_id, result.challenges_completed, result.total_score, result.monthly_ctf_challenges, result.last_activity)
    IS DISTINCT FROM ('fixture-b'::text, 1001, 2002, 3, TIMESTAMPTZ '2026-11-20 15:00:00+00') THEN
    RAISE EXCEPTION 'Totals are wrong: %', result;
  END IF;
  UPDATE public.game_platform_flash_ctf_events SET started_at = '2026-10-01 00:00:00+00' WHERE synced_user_id = 'fixture-b';
  SELECT * INTO STRICT result FROM public.get_game_platform_totals(ARRAY['fixture-b']);
  IF result.last_activity IS DISTINCT FROM TIMESTAMPTZ '2026-11-01 16:41:00+00' THEN
    RAISE EXCEPTION 'Totals are wrong: %', result;
  END IF;

  SELECT * INTO result FROM public.get_game_platform_totals(ARRAY['fixture-b', 'fixture-none']) AS totals
  WHERE totals.synced_user_id = 'fixture-none';
  IF NOT FOUND OR (result.challenges_completed, result.total_score, result.monthly_ctf_challenges, result.last_activity)
    IS DISTINCT FROM (0, 0, 0, NULL::timestamptz) THEN
    RAISE EXCEPTION 'A student without solves has no totals row';
  END IF;
END;
$totals$;

RESET ROLE;
SET LOCAL ROLE coach_student;
DO $student$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.game_platform_stats
    WHERE competitor_id = 'b0000000-0000-4000-8000-000000015003'
      AND challenges_completed = 7 AND total_score = 70 AND last_activity = TIMESTAMPTZ '2026-12-01 10:00:00+00'
  ) THEN
    RAISE EXCEPTION 'Unexpected student score grant: the row is hidden';
  END IF;
END;
$student$;
ROLLBACK;
