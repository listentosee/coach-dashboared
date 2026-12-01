-- Run only on a schema-only Supabase dev branch. All rows below are synthetic.
BEGIN;

DO $$
DECLARE
  v_coach_a uuid := gen_random_uuid();
  v_coach_b uuid := gen_random_uuid();
  v_student_a uuid := gen_random_uuid();
  v_student_b uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_certificate uuid := gen_random_uuid();
  v_campaign uuid := gen_random_uuid();
  v_season_label text := 'S-TEST-' || gen_random_uuid();
  v_expected_counts constant jsonb := '{
    "competitors": 2, "agreements": 1, "teams": 1, "team_members": 1,
    "game_platform_profiles": 1, "game_platform_stats": 1,
    "game_platform_challenge_solves": 1, "game_platform_flash_ctf_events": 1,
    "competitor_certificates": 1, "survey_results": 2,
    "competitor_announcement_recipients": 1
  }';
  v_empty_tables constant text[] := ARRAY[
    'competitors', 'agreements', 'teams', 'team_members', 'game_platform_stats',
    'game_platform_challenge_solves', 'game_platform_flash_ctf_events',
    'competitor_certificates', 'competitor_announcement_recipients',
    'game_platform_sync_state', 'game_platform_stats_raw_data_backup'
  ];
  v_table text;
  v_expected bigint;
  v_actual bigint;
  v_has_rows boolean;
  v_result jsonb;
  v_snapshot_id uuid;
BEGIN
  -- Refuse to exercise the real sweep over any pre-existing source rows.
  FOREACH v_table IN ARRAY v_empty_tables || ARRAY['game_platform_profiles', 'survey_results'] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', v_table) INTO v_has_rows;
    IF v_has_rows THEN
      RAISE EXCEPTION 'Task 2 assertions require a schema-only dev branch: public.% has rows', v_table;
    END IF;
  END LOOP;

  IF has_function_privilege('anon', 'public.run_season_archive(text, boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.run_season_archive(text, boolean)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.run_season_archive(text, boolean)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Unexpected execute permissions for run_season_archive';
  END IF;

  -- Synthetic fixtures only. Keep auth emails NULL to avoid auto-creating profiles.
  INSERT INTO auth.users (id) VALUES (v_coach_a), (v_coach_b);
  INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
  VALUES
    (v_coach_a, 'coach-a@archive-test.invalid', 'Fixture Coach A', 'Fixture', 'A', 'Fixture School'),
    (v_coach_b, 'coach-b@archive-test.invalid', 'Fixture Coach B', 'Fixture', 'B', 'Fixture School');

  INSERT INTO public.competitors (id, coach_id, first_name, last_name)
  VALUES
    (v_student_a, v_coach_a, 'Fixture Student', 'A'),
    (v_student_b, v_coach_b, 'Fixture Student', 'B');

  INSERT INTO public.agreements (competitor_id, request_id, template_kind)
  VALUES (v_student_a, 'archive-fixture-request', 'adult');

  INSERT INTO public.teams (id, coach_id, name)
  VALUES (v_team, v_coach_a, 'Fixture Team');

  INSERT INTO public.team_members (team_id, competitor_id) VALUES (v_team, v_student_a);

  INSERT INTO public.game_platform_profiles (coach_id, competitor_id, metactf_role, synced_user_id)
  VALUES
    (v_coach_a, NULL, 'coach', 'archive-fixture-coach'),
    (NULL, v_student_a, 'user', 'archive-fixture-student');

  INSERT INTO public.game_platform_stats (competitor_id) VALUES (v_student_a);

  -- Use explicit identity values so the test does not advance live-style sequences.
  INSERT INTO public.game_platform_challenge_solves (id, synced_user_id, challenge_solve_id)
  VALUES
    (-1001, 'archive-fixture-student', 1001),
    (-1002, 'archive-fixture-orphan', 1002);

  INSERT INTO public.game_platform_flash_ctf_events (id, synced_user_id, event_id)
  VALUES
    (-1001, 'archive-fixture-student', 'archive-fixture-event'),
    (-1002, 'archive-fixture-orphan', 'archive-fixture-event');

  INSERT INTO public.competitor_certificates (id, competitor_id, certificate_year)
  VALUES (v_certificate, v_student_a, 2026);

  INSERT INTO public.survey_results (
    type, competitor_id, coach_profile_id, competitor_certificate_id, fillout_submission_id
  )
  VALUES
    ('competitor', v_student_a, NULL, v_certificate, 'archive-fixture-student-survey'),
    ('competitor', NULL, NULL, NULL, 'archive-fixture-disconnected-student-survey'),
    ('coach', NULL, v_coach_a, NULL, 'archive-fixture-coach-survey');

  INSERT INTO public.competitor_announcement_campaigns (id, subject, body_markdown, body_html, created_by)
  VALUES (v_campaign, 'Fixture', 'Fixture', '<p>Fixture</p>', v_coach_a);

  INSERT INTO public.competitor_announcement_recipients (campaign_id, competitor_id, email)
  VALUES (v_campaign, v_student_a, 'student-a@archive-test.invalid');

  INSERT INTO public.game_platform_sync_state (synced_user_id) VALUES ('archive-fixture-student');
  INSERT INTO public.game_platform_stats_raw_data_backup (competitor_id) VALUES (v_student_a);

  INSERT INTO public.job_queue_settings (id, processing_enabled) VALUES (1, false)
  ON CONFLICT (id) DO UPDATE SET processing_enabled = EXCLUDED.processing_enabled;

  SELECT count(*) INTO v_actual FROM public.competitors;
  v_result := public.run_season_archive(v_season_label);

  IF v_result IS DISTINCT FROM jsonb_build_object(
    'dry_run', true, 'season_label', v_season_label, 'counts', v_expected_counts
  ) THEN
    RAISE EXCEPTION 'Dry-run did not return the expected source counts';
  END IF;

  IF (SELECT count(*) FROM public.competitors) <> v_actual OR EXISTS (
    SELECT 1 FROM student_archive.snapshots WHERE season_label = v_season_label
  ) THEN
    RAISE EXCEPTION 'Dry-run changed the live roster or wrote a snapshot';
  END IF;

  IF public.run_season_archive(v_season_label, NULL) IS DISTINCT FROM v_result THEN
    RAISE EXCEPTION 'A null dry-run argument must be non-destructive';
  END IF;

  v_result := public.run_season_archive(v_season_label, false);
  v_snapshot_id := (v_result ->> 'snapshot_id')::uuid;

  IF v_snapshot_id IS NULL OR v_result IS DISTINCT FROM jsonb_build_object(
    'snapshot_id', v_snapshot_id, 'dry_run', false, 'season_label', v_season_label, 'counts', v_expected_counts
  ) OR NOT EXISTS (
    SELECT 1 FROM student_archive.snapshots
    WHERE snapshot_id = v_snapshot_id AND season_label = v_season_label
      AND status = 'complete' AND counts = v_expected_counts
  ) THEN
    RAISE EXCEPTION 'Sweep did not return and record a completed snapshot with the expected counts';
  END IF;

  FOR v_table, v_expected IN SELECT key, value::bigint FROM jsonb_each_text(v_expected_counts) LOOP
    EXECUTE format('SELECT count(*) FROM student_archive.%I WHERE snapshot_id = $1 AND season_label = $2', v_table)
      INTO v_actual USING v_snapshot_id, v_season_label;
    IF v_actual <> v_expected THEN
      RAISE EXCEPTION 'Unexpected archived row count for student_archive.%', v_table;
    END IF;
  END LOOP;

  FOREACH v_table IN ARRAY v_empty_tables LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', v_table) INTO v_has_rows;
    IF v_has_rows THEN
      RAISE EXCEPTION 'Sweep left rows in public.%', v_table;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM public.game_platform_profiles WHERE competitor_id IS NOT NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM public.game_platform_profiles WHERE coach_id = v_coach_a AND competitor_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Sweep did not clear only the competitor game-platform profile';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.survey_results WHERE type = 'competitor'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.survey_results WHERE type = 'coach' AND coach_profile_id = v_coach_a
  ) THEN
    RAISE EXCEPTION 'Sweep did not clear only the competitor surveys';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM student_archive.competitors
    WHERE snapshot_id = v_snapshot_id AND id = v_student_a
      AND coach_name = 'Fixture Coach A' AND coach_email = 'coach-a@archive-test.invalid'
  ) OR NOT EXISTS (
    SELECT 1 FROM student_archive.team_members
    WHERE snapshot_id = v_snapshot_id AND competitor_id = v_student_a AND team_name = 'Fixture Team'
  ) THEN
    RAISE EXCEPTION 'Sweep did not capture the coach and team labels';
  END IF;

  BEGIN
    PERFORM public.run_season_archive(v_season_label, false);
    RAISE EXCEPTION 'Expected duplicate season to raise';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'season has already been archived' THEN
      RAISE;
    END IF;
  END;

  UPDATE public.job_queue_settings SET processing_enabled = true WHERE id = 1;
  BEGIN
    PERFORM public.run_season_archive(v_season_label || '-queue-enabled', false);
    RAISE EXCEPTION 'Expected an enabled job queue to raise';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'job queue must be paused before archiving' THEN
      RAISE;
    END IF;
  END;
END
$$;

ROLLBACK;
