-- Run on a disposable or preview database after game-platform access isolation.
-- All synthetic fixtures and writes in this assertion roll back.
BEGIN;

DO $$
DECLARE
  relation_name text;
  expected_policy text;
  relation_oid regclass;
BEGIN
  FOR relation_name, expected_policy IN VALUES
    ('game_platform_challenge_solves', 'gp_challenge_solves_authorized_select'),
    ('game_platform_flash_ctf_events', 'gp_flash_events_authorized_select'),
    ('game_platform_sync_state', 'gp_sync_state_authorized_select')
  LOOP
    relation_oid := ('public.' || relation_name)::regclass;
    IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = relation_oid)
      OR (SELECT count(*) FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = relation_name) <> 1
      OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_policies
        WHERE schemaname = 'public' AND tablename = relation_name
          AND policyname = expected_policy AND roles = ARRAY['authenticated']::name[] AND cmd = 'SELECT'
      )
    THEN
      RAISE EXCEPTION 'Expected a single scoped authenticated read policy for %', relation_name;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_policies
      WHERE schemaname = 'public' AND tablename = relation_name AND policyname = expected_policy
        AND qual LIKE '%SELECT%is_admin_user()%'
        AND qual LIKE '%SELECT%readable_game_activity_synced_user_ids()%'
        AND qual NOT LIKE '%can_read_competitor_game_activity(%'
    ) THEN
      RAISE EXCEPTION 'Expected statement-scoped, zero-argument authorization for %', relation_name;
    END IF;

    IF pg_catalog.has_any_column_privilege('anon', relation_oid, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR pg_catalog.has_table_privilege('anon', relation_oid, 'DELETE,TRUNCATE,TRIGGER')
      OR pg_catalog.has_any_column_privilege('authenticated', relation_oid, 'INSERT,UPDATE,REFERENCES')
      OR pg_catalog.has_table_privilege('authenticated', relation_oid, 'DELETE,TRUNCATE,TRIGGER')
    THEN
      RAISE EXCEPTION 'Destructive or anonymous privileges remain on %', relation_name;
    END IF;
  END LOOP;

  IF pg_catalog.has_column_privilege('authenticated', 'public.game_platform_challenge_solves', 'raw_payload', 'SELECT')
    OR pg_catalog.has_column_privilege('authenticated', 'public.game_platform_flash_ctf_events', 'raw_payload', 'SELECT')
  THEN
    RAISE EXCEPTION 'An authenticated session can select provider payloads directly';
  END IF;

  IF pg_catalog.has_any_column_privilege('authenticated', 'public.game_platform_profiles', 'INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('authenticated', 'public.game_platform_profiles', 'DELETE,TRUNCATE')
  THEN
    RAISE EXCEPTION 'An authenticated session can mutate the game-platform binding';
  END IF;
END $$;

DO $$
DECLARE
  coach_a uuid := gen_random_uuid();
  coach_b uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  student_a uuid := gen_random_uuid();
  student_b uuid := gen_random_uuid();
  student_unverified uuid := gen_random_uuid();
  team_a uuid := gen_random_uuid();
  team_b uuid := gen_random_uuid();
  unconfirmed_id text := student_unverified::text;
  unbound_id text := 'fixture-unbound-' || gen_random_uuid()::text;
  fixture_ids text[];
  relation_name text;
  row_count integer;
  own_count integer;
  report jsonb;
BEGIN
  fixture_ids := ARRAY[student_a::text, student_b::text, unconfirmed_id, unbound_id];
  INSERT INTO auth.users (id) VALUES (coach_a), (coach_b), (admin_id);
  INSERT INTO public.profiles (id, email, role, full_name, first_name, last_name, school_name)
  VALUES
    (coach_a, coach_a || '@game-access.invalid', 'coach', 'Fixture Coach A', 'Fixture', 'A', 'Fixture School'),
    (coach_b, coach_b || '@game-access.invalid', 'coach', 'Fixture Coach B', 'Fixture', 'B', 'Fixture School'),
    (admin_id, admin_id || '@game-access.invalid', 'admin', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture School');

  INSERT INTO public.competitors (id, coach_id, first_name, last_name, game_platform_id)
  VALUES (student_a, coach_a, 'Fixture', 'A', student_a::text),
    (student_b, coach_b, 'Fixture', 'B', student_b::text),
    (student_unverified, coach_a, 'Fixture', 'Unverified', NULL);

  INSERT INTO public.teams (id, coach_id, name, division, affiliation)
  VALUES (team_a, coach_a, 'Fixture Team A', 'high_school', 'Fixture School A'),
    (team_b, coach_b, 'Fixture Team B', 'high_school', 'Fixture School B');
  INSERT INTO public.team_members (team_id, competitor_id)
  VALUES (team_a, student_a), (team_b, student_b);

  -- Use the existing integration database role for the write fixtures.
  SET LOCAL ROLE service_role;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"service_role"}', true);

  INSERT INTO public.game_platform_profiles (competitor_id, metactf_role, synced_user_id, metactf_user_id, status)
  VALUES (student_a, 'user', student_a::text, 1001, 'approved'),
    (student_b, 'user', student_b::text, 1002, 'approved'),
    (student_unverified, 'user', unconfirmed_id, 1003, 'approved')
  ON CONFLICT (competitor_id) DO UPDATE SET status = EXCLUDED.status;

  INSERT INTO public.game_platform_challenge_solves
    (synced_user_id, challenge_solve_id, challenge_title, challenge_category, challenge_points, solved_at, raw_payload)
  SELECT fixture_id, 101, 'Fixture challenge', 'Cryptography', 50, '2026-02-17T15:00:00Z'::timestamptz,
    '{"nist_nice_work_roles":["SP-SYS-001"],"private_provider_field":"synthetic"}'::jsonb
  FROM unnest(fixture_ids) AS fixture(fixture_id)
  ON CONFLICT (synced_user_id, source, event_key, challenge_solve_id) DO UPDATE SET challenge_points = EXCLUDED.challenge_points;

  INSERT INTO public.game_platform_flash_ctf_events
    (synced_user_id, event_id, flash_ctf_name, challenges_solved, points_earned, started_at, raw_payload)
  SELECT fixture_id, 'fixture-event', 'Fixture CTF', 2, 30, '2026-02-18T15:00:00Z'::timestamptz,
    '{"rank":4,"max_points_possible":100,"private_provider_field":"synthetic"}'::jsonb
  FROM unnest(fixture_ids) AS fixture(fixture_id)
  ON CONFLICT (synced_user_id, event_id) DO UPDATE SET points_earned = EXCLUDED.points_earned;

  INSERT INTO public.game_platform_sync_state (synced_user_id, last_result, last_login_at)
  SELECT fixture_id, 'success', '2026-02-19T15:00:00Z'::timestamptz
  FROM unnest(fixture_ids) AS fixture(fixture_id)
  ON CONFLICT (synced_user_id) DO UPDATE SET last_login_at = EXCLUDED.last_login_at;

  IF (SELECT count(*) FROM public.game_platform_sync_state WHERE synced_user_id = ANY(fixture_ids)) <> 4 THEN
    RAISE EXCEPTION 'The worker could not write or read the fixture activity';
  END IF;
  RESET ROLE;

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', coach_a)::text, true
  );

  FOREACH relation_name IN ARRAY ARRAY[
    'game_platform_challenge_solves', 'game_platform_flash_ctf_events', 'game_platform_sync_state'
  ] LOOP
    EXECUTE pg_catalog.format(
      'SELECT count(*), count(*) FILTER (WHERE synced_user_id = $1) FROM public.%I WHERE synced_user_id = ANY($2)',
      relation_name
    ) INTO row_count, own_count USING student_a::text, fixture_ids;
    IF row_count <> 1 OR own_count <> 1 THEN
      RAISE EXCEPTION 'Wrong coach activity scope on %', relation_name;
    END IF;
  END LOOP;

  BEGIN
    UPDATE public.game_platform_profiles SET synced_user_id = student_b::text WHERE competitor_id = student_a;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for mutating the authoritative mapping';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  IF NOT EXISTS (
    SELECT 1
    FROM public.team_members AS membership
    JOIN public.teams AS team ON team.id = membership.team_id
    WHERE membership.competitor_id = student_a
      AND team.division = 'high_school' AND team.affiliation = 'Fixture School A'
      AND team.game_platform_synced_at IS NULL AND team.game_platform_id IS NULL
  ) OR EXISTS (
    SELECT 1 FROM public.team_members WHERE competitor_id = student_b
  ) THEN
    RAISE EXCEPTION 'The session team projections did not retain the owning roster';
  END IF;

  SELECT count(*) INTO row_count FROM public.get_dashboard_category_totals(fixture_ids)
  WHERE synced_user_id = student_a::text AND points = 50;
  IF row_count <> 1
    OR EXISTS (SELECT 1 FROM public.get_dashboard_category_totals(fixture_ids) WHERE synced_user_id <> student_a::text)
  THEN
    RAISE EXCEPTION 'Dashboard totals did not inherit the coach scope';
  END IF;

  SELECT count(*) INTO row_count
  FROM public.get_work_based_learning_hours(fixture_ids, NULL, NULL, 30, 10, 15, 120, 210, 'Fixture Mayor');
  IF row_count <> 2 OR EXISTS (
    SELECT 1 FROM public.get_work_based_learning_hours(fixture_ids, NULL, NULL, 30, 10, 15, 120, 210, 'Fixture Mayor')
    WHERE synced_user_id <> student_a::text
  ) THEN
    RAISE EXCEPTION 'Work-based learning rows did not inherit the coach scope';
  END IF;

  report := public.get_competitor_game_report_activity(student_a);
  IF (report#>'{solves,0,nist_roles}') IS DISTINCT FROM '["SP-SYS-001"]'::jsonb
    OR (report#>'{events,0,rank}') IS DISTINCT FROM '4'::jsonb
    OR (report#>'{events,0,max_points_possible}') IS DISTINCT FROM '100'::jsonb
    OR report::text LIKE '%private_provider_field%'
  THEN
    RAISE EXCEPTION 'The scoped report did not preserve only the approved derived fields';
  END IF;
  IF public.get_competitor_game_report_activity(student_b) <> '{"solves":[],"events":[]}'::jsonb
    OR public.get_competitor_game_report_activity(student_unverified) <> '{"solves":[],"events":[]}'::jsonb
  THEN
    RAISE EXCEPTION 'The report admitted an unrelated or unverified student';
  END IF;

  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', coach_b)::text, true
  );
  IF (SELECT count(*) FROM public.game_platform_sync_state WHERE synced_user_id = ANY(fixture_ids)) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.game_platform_sync_state WHERE synced_user_id = student_b::text)
    OR pg_catalog.jsonb_array_length(public.get_competitor_game_report_activity(student_b)->'solves') <> 1
    OR public.get_competitor_game_report_activity(student_a) <> '{"solves":[],"events":[]}'::jsonb
  THEN
    RAISE EXCEPTION 'The second coach did not retain only their verified activity';
  END IF;

  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', admin_id)::text, true
  );
  IF (SELECT count(*) FROM public.get_dashboard_category_totals(fixture_ids)) <> 4
    OR (SELECT count(*) FROM public.game_platform_sync_state WHERE synced_user_id = ANY(fixture_ids)) <> 4
    OR (SELECT COALESCE(sum(solves), 0) FROM public.get_analytics_challenge_activity_monthly()
      WHERE month = DATE '2026-02-01' AND source = 'odl') < 4
    OR pg_catalog.jsonb_array_length(public.get_competitor_game_report_activity(student_b)->'solves') <> 1
  THEN
    RAISE EXCEPTION 'Verified admin reports did not retain all required activity';
  END IF;

  RESET ROLE;
  IF NOT pg_catalog.has_function_privilege('authenticated', 'public.readable_game_activity_synced_user_ids()', 'EXECUTE')
    OR pg_catalog.has_function_privilege('service_role', 'public.readable_game_activity_synced_user_ids()', 'EXECUTE')
    OR pg_catalog.has_function_privilege('anon', 'public.readable_game_activity_synced_user_ids()', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'The statement-scoped ID function is not restricted to authenticated callers';
  END IF;

  IF pg_catalog.has_function_privilege('anon', 'public.get_competitor_game_report_activity(uuid)', 'EXECUTE')
    OR pg_catalog.has_function_privilege('anon', 'public.can_read_competitor_game_activity(text)', 'EXECUTE')
    OR pg_catalog.has_function_privilege('anon', 'public.get_dashboard_category_totals(text[])', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'An anonymous caller still has a game activity RPC grant';
  END IF;
END $$;

ROLLBACK;
