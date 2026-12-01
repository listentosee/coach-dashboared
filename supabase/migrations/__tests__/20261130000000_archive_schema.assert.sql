DO $$
BEGIN
  IF NOT (to_regnamespace('student_archive') IS NOT NULL) THEN
    RAISE EXCEPTION 'student_archive schema is missing';
  END IF;
END
$$;

DO $$
DECLARE
  expected_table text;
BEGIN
  FOREACH expected_table IN ARRAY ARRAY[
    'snapshots', 'competitors', 'agreements', 'teams', 'team_members',
    'game_platform_profiles', 'game_platform_stats',
    'game_platform_challenge_solves', 'game_platform_flash_ctf_events',
    'competitor_certificates', 'survey_results',
    'competitor_announcement_recipients'
  ] LOOP
    IF NOT (EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS relation
      WHERE relation.relnamespace = 'student_archive'::regnamespace
        AND relation.relname = expected_table
        AND relation.relkind = 'r'
    )) THEN
      RAISE EXCEPTION 'Archive table student_archive.% is missing', expected_table;
    END IF;
  END LOOP;
END
$$;

DO $$
BEGIN
  IF NOT (has_schema_privilege('anon', 'student_archive', 'USAGE') IS FALSE) THEN
    RAISE EXCEPTION 'anon can use student_archive';
  END IF;

  IF NOT (has_schema_privilege('authenticated', 'student_archive', 'USAGE') IS FALSE) THEN
    RAISE EXCEPTION 'authenticated can use student_archive';
  END IF;

  IF NOT (has_table_privilege('authenticated', 'student_archive.competitors', 'SELECT') IS FALSE) THEN
    RAISE EXCEPTION 'authenticated can select from student_archive.competitors';
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT (EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_info
    JOIN pg_catalog.pg_attribute AS column_info
      ON column_info.attrelid = constraint_info.conrelid
     AND constraint_info.conkey = ARRAY[column_info.attnum]
    WHERE constraint_info.conrelid = 'student_archive.snapshots'::regclass
      AND constraint_info.contype = 'u'
      AND column_info.attname = 'season_label'
  )) THEN
    RAISE EXCEPTION 'student_archive.snapshots.season_label must have a unique constraint';
  END IF;
END
$$;
