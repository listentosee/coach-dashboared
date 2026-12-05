\set ON_ERROR_STOP on
-- Run at the Task 1 migration checkpoint on a disposable database.
BEGIN;

DO $test$
DECLARE
  student oid := to_regrole('coach_student');
  competitor_columns text[] := ARRAY['id', 'first_name', 'game_handle', 'coach_id', 'auth_user_id', 'status'];
  announcement_columns text[] := ARRAY['id', 'subject', 'body_markdown'];
  target record;
  grant_name text;
BEGIN
  IF student IS NULL THEN RAISE EXCEPTION 'Student workload role is missing'; END IF;

  IF NOT EXISTS (
    SELECT FROM pg_roles WHERE oid = student
      AND NOT (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND rolconnlimit = -1 AND rolvaliduntil IS NULL
  ) OR EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = student)
  OR NOT EXISTS (
    SELECT FROM pg_auth_members WHERE roleid = student AND member = 'authenticator'::regrole
      AND grantor = 'postgres'::regrole AND NOT admin_option AND NOT inherit_option AND set_option
  ) OR EXISTS (
    SELECT FROM pg_auth_members WHERE member = student OR (roleid = student AND NOT (
      (member = 'authenticator'::regrole AND grantor = 'postgres'::regrole
        AND NOT admin_option AND NOT inherit_option AND set_option)
      OR (member = 'postgres'::regrole AND grantor = 10 AND admin_option AND NOT inherit_option AND NOT set_option)
    ))
  ) THEN
    RAISE EXCEPTION 'Student workload role attributes or gateway membership differ';
  END IF;

  IF NOT has_schema_privilege(student, 'public', 'USAGE')
    OR has_schema_privilege(student, 'public', 'CREATE')
    OR has_schema_privilege(student, 'vault', 'USAGE,CREATE') THEN
    RAISE EXCEPTION 'Student workload schema privileges differ';
  END IF;

  IF (SELECT count(*) FROM pg_policy WHERE student = ANY(polroles)) <> 3
    OR NOT EXISTS (
      SELECT FROM pg_policy WHERE polname = 'central_student_select_competitors'
        AND polrelid = 'public.competitors'::regclass
        AND polcmd = 'r' AND polpermissive AND polroles = ARRAY[student] AND pg_get_expr(polqual, polrelid) = 'true'
    ) OR NOT EXISTS (
      SELECT FROM pg_policy WHERE polname = 'central_student_select_competitor_announcement_campaigns'
        AND polrelid = 'public.competitor_announcement_campaigns'::regclass
        AND polcmd = 'r' AND polpermissive AND polroles = ARRAY[student] AND pg_get_expr(polqual, polrelid) = 'true'
    ) OR NOT EXISTS (
      SELECT FROM pg_policy WHERE polname = 'central_student_insert_activity_logs'
        AND polrelid = 'public.activity_logs'::regclass
        AND polcmd = 'a' AND polpermissive AND polroles = ARRAY[student] AND pg_get_expr(polwithcheck, polrelid) = 'true'
    ) THEN RAISE EXCEPTION 'Student workload RLS contracts differ'; END IF;

  FOR target IN
    SELECT c.oid, n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND n.nspname IN ('public', 'storage', 'student_archive', 'team_image_security', 'vault', 'auth')
  LOOP
    FOREACH grant_name IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] LOOP
      IF has_table_privilege(student, target.oid, grant_name)
        IS DISTINCT FROM (target.oid = 'public.activity_logs'::regclass AND grant_name = 'INSERT') THEN
        RAISE EXCEPTION 'Unexpected student workload % on %.%', grant_name, target.nspname, target.relname;
      END IF;
    END LOOP;
    IF has_any_column_privilege(student, target.oid, 'UPDATE,REFERENCES')
      OR (target.oid <> 'public.activity_logs'::regclass AND has_any_column_privilege(student, target.oid, 'INSERT'))
      OR (target.oid NOT IN ('public.competitors'::regclass, 'public.competitor_announcement_campaigns'::regclass)
        AND has_any_column_privilege(student, target.oid, 'SELECT')) THEN
      RAISE EXCEPTION 'Unexpected student workload column privilege on %.%', target.nspname, target.relname;
    END IF;
  END LOOP;

  FOR target IN
    SELECT attrelid, attnum, attname FROM pg_attribute
    WHERE attnum > 0 AND NOT attisdropped
      AND attrelid IN ('public.competitors'::regclass, 'public.competitor_announcement_campaigns'::regclass)
  LOOP
    IF has_column_privilege(student, target.attrelid, target.attnum, 'SELECT')
      IS DISTINCT FROM (CASE WHEN target.attrelid = 'public.competitors'::regclass THEN
        target.attname = ANY(competitor_columns) ELSE target.attname = ANY(announcement_columns) END) THEN
      RAISE EXCEPTION 'Unexpected student column scope on % %', target.attrelid::regclass, target.attname;
    END IF;
  END LOOP;

  IF NOT has_function_privilege(student, 'public.data_api_guard()', 'EXECUTE')
    OR EXISTS (
      SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('public', 'storage', 'student_archive', 'team_image_security', 'vault', 'auth')
        AND p.prosecdef AND p.oid <> 'public.data_api_guard()'::regprocedure
        AND has_function_privilege(student, p.oid, 'EXECUTE')
    ) THEN
    RAISE EXCEPTION 'Unexpected student workload definer function privileges';
  END IF;

  IF EXISTS (
    SELECT FROM unnest(ARRAY[
      'public.competitors'::regclass, 'public.competitor_announcement_campaigns'::regclass, 'public.activity_logs'::regclass
    ]) AS target_table(oid)
    WHERE has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      OR has_any_column_privilege('anon', oid, 'SELECT,INSERT,UPDATE,REFERENCES')
  ) THEN RAISE EXCEPTION 'Anonymous privileges changed on a student workload relation'; END IF;
END;
$test$;

SELECT gen_random_uuid() AS student_role_fixture_coach, gen_random_uuid() AS student_role_fixture_competitor,
       gen_random_uuid() AS student_role_fixture_announcement \gset
SELECT set_config('coach_test.student_role_competitor', :'student_role_fixture_competitor', true) AS competitor_setting,
       set_config('coach_test.student_role_announcement', :'student_role_fixture_announcement', true) AS announcement_setting \gset

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES (:'student_role_fixture_coach', :'student_role_fixture_coach' || '@example.invalid',
        '{"provider":"email"}', '{}');
INSERT INTO public.competitors (id, coach_id, first_name, last_name)
VALUES (:'student_role_fixture_competitor', :'student_role_fixture_coach', 'Fixture', 'Competitor');
INSERT INTO public.competitor_announcement_campaigns (id, subject, body_markdown, body_html, created_by)
VALUES (:'student_role_fixture_announcement', 'Synthetic announcement', 'Fixture text', '<p>Fixture text</p>',
  :'student_role_fixture_coach');

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_student;
DO $test$
DECLARE
  now_seconds bigint := floor(extract(epoch FROM clock_timestamp()));
  claims jsonb;
  invalid jsonb;
  results text;
  details text;
  probe text;
BEGIN
  claims := jsonb_build_object('role', 'coach_student', 'iss', 'https://kms.vercel.com/532cfaa1-5339-435d-ae9d-fa906cc01abb',
    'sub', '121b82f4-19d9-4aff-86cc-f0376f1da679', 'aud', 'authenticated', 'iat', now_seconds, 'exp', now_seconds + 300);
  PERFORM set_config('request.jwt.claims', claims::text, true);
  PERFORM public.data_api_guard();

  PERFORM id, first_name, game_handle, coach_id, auth_user_id, status
  FROM public.competitors WHERE id = current_setting('coach_test.student_role_competitor')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected student competitor projection'; END IF;
  PERFORM id, subject, body_markdown FROM public.competitor_announcement_campaigns
  WHERE id = current_setting('coach_test.student_role_announcement')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expected student announcement projection'; END IF;
  INSERT INTO public.activity_logs (action) VALUES ('student_role_fixture');

  FOREACH probe IN ARRAY ARRAY[
    'SELECT last_name FROM public.competitors',
    'SELECT email_personal FROM public.competitors',
    'SELECT parent_email FROM public.competitors',
    'SELECT id FROM public.profiles', 'SELECT id FROM public.teams'
  ] LOOP
    BEGIN
      EXECUTE probe;
      RAISE EXCEPTION 'The student role read outside its student dashboard projection';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  FOREACH invalid IN ARRAY ARRAY[
    claims || '{"iss":"synthetic-untrusted-issuer"}',
    claims || jsonb_build_object('exp', now_seconds + 301)
  ] LOOP
    PERFORM set_config('request.jwt.claims', invalid::text, true);
    BEGIN
      PERFORM public.data_api_guard();
      RAISE EXCEPTION 'Student workload guard accepted invalid claims';
    EXCEPTION WHEN SQLSTATE 'PGRST' THEN
      GET STACKED DIAGNOSTICS results = MESSAGE_TEXT, details = PG_EXCEPTION_DETAIL;
      IF results::jsonb->>'code' IS DISTINCT FROM 'CD401'
        OR details::jsonb->>'status' IS DISTINCT FROM '401'
        OR COALESCE(details::jsonb #>> '{headers,X-CD-Guard}', '') NOT IN ('coach_role_issuer','coach_role_lifetime') THEN
        RAISE EXCEPTION 'Unexpected student workload token rejection';
      END IF;
    END;
  END LOOP;
END;
$test$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

ROLLBACK;
