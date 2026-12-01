-- Synthetic data only. The fixtures and JWT settings roll back after the assertions.
BEGIN;

INSERT INTO auth.users (id) VALUES
  ('6a430000-0000-4000-8000-000000000001'),
  ('6a430000-0000-4000-8000-000000000002');

INSERT INTO public.profiles (id, email, role, full_name, first_name, last_name, school_name)
VALUES
  ('6a430000-0000-4000-8000-000000000001', 'report-admin@archive-test.invalid',
   'admin', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture School'),
  ('6a430000-0000-4000-8000-000000000002', 'report-coach@archive-test.invalid',
   'coach', 'Fixture Coach', 'Fixture', 'Coach', 'Fixture School');

INSERT INTO student_archive.snapshots (snapshot_id, season_label, status)
VALUES
  ('6a430000-0000-4000-8000-000000000003', 'S-REPORTING-TEST', 'complete'),
  ('6a430000-0000-4000-8000-000000000004', 'S-REPORTING-OTHER', 'complete');

INSERT INTO student_archive.competitors (
  id, coach_id, first_name, last_name, coach_name, division, program_track, snapshot_id, season_label
)
VALUES
  ('6a430000-0000-4000-8000-000000000005', '6a430000-0000-4000-8000-000000000002',
   'Fixture', 'Student One', 'Fixture Coach', 'high_school', 'traditional',
   '6a430000-0000-4000-8000-000000000003', 'S-REPORTING-TEST'),
  ('6a430000-0000-4000-8000-000000000006', '6a430000-0000-4000-8000-000000000002',
   'Other', 'Student Two', NULL, NULL, NULL,
   '6a430000-0000-4000-8000-000000000003', 'S-REPORTING-TEST'),
  ('6a430000-0000-4000-8000-000000000005', '6a430000-0000-4000-8000-000000000002',
   'Fixture', 'Student One', 'Fixture Coach', 'high_school', 'traditional',
   '6a430000-0000-4000-8000-000000000004', 'S-REPORTING-OTHER');

INSERT INTO student_archive.teams (id, coach_id, name, snapshot_id, season_label)
VALUES
  ('6a430000-0000-4000-8000-000000000007', '6a430000-0000-4000-8000-000000000002',
   'Fixture Team', '6a430000-0000-4000-8000-000000000003', 'S-REPORTING-TEST'),
  ('6a430000-0000-4000-8000-000000000007', '6a430000-0000-4000-8000-000000000002',
   'Prior Team', '6a430000-0000-4000-8000-000000000004', 'S-REPORTING-OTHER');

INSERT INTO student_archive.team_members (
  id, team_id, competitor_id, team_name, snapshot_id, season_label
)
VALUES
  ('6a430000-0000-4000-8000-000000000008', '6a430000-0000-4000-8000-000000000007',
   '6a430000-0000-4000-8000-000000000005', 'Fixture Team',
   '6a430000-0000-4000-8000-000000000003', 'S-REPORTING-TEST'),
  ('6a430000-0000-4000-8000-000000000008', '6a430000-0000-4000-8000-000000000007',
   '6a430000-0000-4000-8000-000000000005', 'Prior Team',
   '6a430000-0000-4000-8000-000000000004', 'S-REPORTING-OTHER');

SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_snapshot_id constant uuid := '6a430000-0000-4000-8000-000000000003';
  v_student_id constant uuid := '6a430000-0000-4000-8000-000000000005';
  v_counts constant jsonb := '{
    "competitors": 2, "agreements": 0, "teams": 1, "team_members": 1,
    "game_platform_profiles": 0, "game_platform_stats": 0,
    "game_platform_challenge_solves": 0, "game_platform_flash_ctf_events": 0,
    "competitor_certificates": 0, "survey_results": 0,
    "competitor_announcement_recipients": 0
  }';
  v_summary jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"6a430000-0000-4000-8000-000000000001","role":"authenticated"}',
    true
  );

  IF NOT EXISTS (
    SELECT 1 FROM public.list_archived_seasons()
    WHERE snapshot_id = v_snapshot_id
      AND season_label = 'S-REPORTING-TEST'
      AND status = 'complete'
      AND competitor_count = 2
  ) THEN
    RAISE EXCEPTION 'Admin list did not return the seeded snapshot and competitor count';
  END IF;

  v_summary := public.get_archived_season_summary(v_snapshot_id);
  IF (v_summary -> 'counts') IS DISTINCT FROM v_counts
     OR (v_summary -> 'by_division') IS DISTINCT FROM '{"high_school": 1, "unknown": 1}'::jsonb
     OR (v_summary -> 'by_program_track') IS DISTINCT FROM '{"traditional": 1, "unknown": 1}'::jsonb
  THEN
    RAISE EXCEPTION 'Admin summary did not return the expected snapshot counts and rollups';
  END IF;

  IF (SELECT count(*) FROM public.search_archived_students(v_snapshot_id, 'sTuDeNt OnE')) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM public.search_archived_students(v_snapshot_id, 'sTuDeNt OnE')
       WHERE competitor_id = v_student_id AND first_name = 'Fixture'
         AND coach_name = 'Fixture Coach' AND team_name = 'Fixture Team'
     )
     OR (SELECT count(*) FROM public.search_archived_students(v_snapshot_id, 'FIXTURE COACH')) <> 1
     OR (SELECT count(*) FROM public.search_archived_students(v_snapshot_id, 'no match')) <> 0
     OR (SELECT count(*) FROM public.search_archived_students(v_snapshot_id, NULL)) <> 2
     OR (SELECT count(*) FROM public.search_archived_students(v_snapshot_id, '  ')) <> 2
  THEN
    RAISE EXCEPTION 'Admin search did not return the expected filtered results';
  END IF;
END
$$;

DO $$
DECLARE
  v_snapshot_id constant uuid := '6a430000-0000-4000-8000-000000000003';
  v_call text;
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"6a430000-0000-4000-8000-000000000002","role":"authenticated"}',
    true
  );

  FOREACH v_call IN ARRAY ARRAY[
    'SELECT * FROM public.list_archived_seasons()',
    'SELECT public.get_archived_season_summary($1)',
    'SELECT * FROM public.search_archived_students($1, NULL)'
  ] LOOP
    BEGIN
      EXECUTE v_call USING v_snapshot_id;
      RAISE EXCEPTION 'Expected admin-only reporting call to raise';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'not authorized' THEN
        RAISE;
      END IF;
    END;
  END LOOP;
END
$$;

RESET ROLE;
ROLLBACK;
