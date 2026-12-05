-- Rollback-only test for a disposable schema and a synthetic roster.
BEGIN;
DO $fixture$
DECLARE
  source_table text;
  source_has_rows boolean;
BEGIN
  IF current_user <> 'supabase_admin' OR pg_catalog.shobj_description(
    (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()), 'pg_database'
  ) IS DISTINCT FROM 'codex disposable student archive identity fixture' THEN
    RAISE EXCEPTION 'Student archive identity assertions require the disposable fixture';
  END IF;

  FOREACH source_table IN ARRAY ARRAY[
    'competitors', 'agreements', 'teams', 'team_members', 'game_platform_profiles', 'game_platform_stats',
    'game_platform_challenge_solves', 'game_platform_flash_ctf_events', 'competitor_certificates',
    'survey_results', 'competitor_announcement_recipients', 'game_platform_sync_state',
    'game_platform_stats_raw_data_backup'
  ] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', source_table) INTO source_has_rows;
    IF source_has_rows THEN RAISE EXCEPTION 'Archive fixture requires an empty source table: %', source_table; END IF;
  END LOOP;

  IF NOT has_function_privilege('coach_admin', 'public.run_season_archive(text, boolean)', 'EXECUTE')
    OR has_function_privilege('coach_app', 'public.run_season_archive(text, boolean)', 'EXECUTE')
    OR has_function_privilege('coach_student', 'public.run_season_archive(text, boolean)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.run_season_archive(text, boolean)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.run_season_archive(text, boolean)', 'EXECUTE')
    OR has_schema_privilege('coach_student', 'student_archive', 'USAGE,CREATE')
    OR has_any_column_privilege('coach_student', 'student_archive.competitors', 'SELECT,INSERT,UPDATE,REFERENCES') THEN
    RAISE EXCEPTION 'Archive routine or storage privilege boundary changed';
  END IF;
END;
$fixture$;

SELECT gen_random_uuid() AS fixture_coach, gen_random_uuid() AS fixture_account,
       gen_random_uuid() AS fixture_student, gen_random_uuid() AS fixture_unlinked \gset
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES (:'fixture_coach', NULL, '{}', '{}'),
       (:'fixture_account', :'fixture_account' || '@example.invalid', '{"account_type":"student"}', '{}');
INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
VALUES (:'fixture_coach', :'fixture_coach' || '@example.invalid', 'Fixture Coach', 'Fixture', 'Coach', 'Fixture school');
INSERT INTO public.competitors (id, coach_id, first_name, last_name)
VALUES (:'fixture_student', :'fixture_coach', 'Fixture', 'Linked'),
       (:'fixture_unlinked', :'fixture_coach', 'Fixture', 'Unlinked');
INSERT INTO public.game_handles (handle, owner_kind, owner_id)
VALUES ('cg-ab2cd3', 'competitor', :'fixture_student');
UPDATE public.competitors SET game_handle = 'cg-ab2cd3', auth_user_id = :'fixture_account'
WHERE id = :'fixture_student';
INSERT INTO public.job_queue_settings (id, processing_enabled) VALUES (1, true)
ON CONFLICT (id) DO UPDATE SET processing_enabled = EXCLUDED.processing_enabled;

SET LOCAL ROLE coach_admin;
DO $pause_required$
BEGIN
  BEGIN
    PERFORM public.run_season_archive('task12-queue-enabled', false);
    RAISE EXCEPTION 'The archive accepted a live queue';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'job queue must be paused before archiving' THEN RAISE; END IF;
  END;
END;
$pause_required$;
RESET ROLE;

UPDATE public.job_queue_settings SET processing_enabled = false WHERE id = 1;

SET LOCAL ROLE coach_admin;
SELECT public.run_season_archive('task12-student-identities') AS fixture_dry \gset
RESET ROLE;

SELECT set_config('coach_test.archive_identity_dry', :'fixture_dry', true) \gset
DO $dry_run$
DECLARE result jsonb := current_setting('coach_test.archive_identity_dry')::jsonb;
BEGIN
  IF result->>'dry_run' IS DISTINCT FROM 'true' OR result #>> '{counts,competitors}' IS DISTINCT FROM '2'
    OR EXISTS (SELECT 1 FROM student_archive.snapshots WHERE season_label = 'task12-student-identities')
    OR (SELECT count(*) FROM public.competitors) <> 2 THEN
    RAISE EXCEPTION 'Dry run did not preserve the existing count or write boundary';
  END IF;
END;
$dry_run$;

SET LOCAL ROLE coach_admin;
SELECT public.run_season_archive('task12-student-identities', false) AS fixture_sweep \gset
RESET ROLE;

SELECT set_config('coach_test.archive_identity_sweep', :'fixture_sweep', true),
       set_config('coach_test.archive_identity_linked', :'fixture_student', true),
       set_config('coach_test.archive_identity_unlinked', :'fixture_unlinked', true),
       set_config('coach_test.archive_identity_account', :'fixture_account', true) \gset
DO $snapshot$
DECLARE
  result jsonb := current_setting('coach_test.archive_identity_sweep')::jsonb;
  dry jsonb := current_setting('coach_test.archive_identity_dry')::jsonb;
  snapshot uuid := (result->>'snapshot_id')::uuid;
BEGIN
  IF snapshot IS NULL OR result->>'dry_run' IS DISTINCT FROM 'false' OR result->'counts' IS DISTINCT FROM dry->'counts'
    OR EXISTS (SELECT 1 FROM public.competitors)
    OR NOT EXISTS (
      SELECT 1 FROM student_archive.snapshots
      WHERE snapshot_id = snapshot AND status = 'complete' AND counts = result->'counts'
    ) THEN RAISE EXCEPTION 'Season archive changed its snapshot or count contract'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM student_archive.competitors WHERE snapshot_id = snapshot
      AND id = current_setting('coach_test.archive_identity_linked')::uuid
      AND game_handle = 'cg-ab2cd3' AND auth_user_id = current_setting('coach_test.archive_identity_account')::uuid
  ) OR NOT EXISTS (
    SELECT 1 FROM student_archive.competitors WHERE snapshot_id = snapshot
      AND id = current_setting('coach_test.archive_identity_unlinked')::uuid
      AND game_handle IS NULL AND auth_user_id IS NULL
  ) THEN RAISE EXCEPTION 'Season archive did not preserve both linked and unlinked identities'; END IF;
END;
$snapshot$;
ROLLBACK;
