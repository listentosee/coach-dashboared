\set ON_ERROR_STOP on
-- Rollback-only fixtures. Run on a disposable replay or preview.
BEGIN;

-- The disposable fixture can lack the managed authenticated Storage ACL.
-- Mirror the reviewed hosted ACL within the rollback fixture to exercise RLS.
DO $fixture$
BEGIN
  IF NOT (
    has_table_privilege('authenticated', 'storage.objects', 'SELECT')
    AND has_table_privilege('authenticated', 'storage.objects', 'INSERT')
    AND has_table_privilege('authenticated', 'storage.objects', 'UPDATE')
    AND has_table_privilege('authenticated', 'storage.objects', 'DELETE')
  ) THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
  END IF;
END;
$fixture$;

SELECT gen_random_uuid() AS boundary_coach, gen_random_uuid() AS boundary_admin,
       gen_random_uuid() AS boundary_student, gen_random_uuid() AS boundary_document \gset
SELECT set_config('coach_test.boundary_coach', :'boundary_coach', true) AS coach_setting,
       set_config('coach_test.boundary_admin', :'boundary_admin', true) AS admin_setting,
       set_config('coach_test.boundary_student', :'boundary_student', true) AS student_setting,
       set_config('coach_test.boundary_document', :'boundary_document', true) AS document_setting \gset

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES (:'boundary_coach', :'boundary_coach' || '@example.invalid', '{"provider":"email"}', '{}'),
       (:'boundary_admin', :'boundary_admin' || '@example.invalid', '{"provider":"email"}', '{}'),
       (:'boundary_student', :'boundary_student' || '@example.invalid',
         '{"provider":"email","account_type":"student"}', '{}');

UPDATE public.profiles SET role = 'admin' WHERE id = :'boundary_admin';

INSERT INTO public.coach_library_documents (id, description, file_path, file_name, content_type)
VALUES (:'boundary_document', 'Synthetic boundary fixture', 'library/' || :'boundary_document' || '.pdf',
        'document.pdf', 'application/pdf');

INSERT INTO storage.objects (bucket_id, name)
VALUES ('coach-library', 'library/' || :'boundary_document' || '.pdf'),
       ('messages', :'boundary_document' || '/boundary-fixture.txt');

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;

DO $test$
DECLARE
  student uuid := current_setting('coach_test.boundary_student')::uuid;
  coach uuid := current_setting('coach_test.boundary_coach')::uuid;
  request record;
  response text;
  details text;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_db_role_setting
    WHERE setrole = 'authenticator'::regrole AND setdatabase = 0
      AND 'pgrst.db_pre_request=public.data_api_guard' = ANY (setconfig)
  ) THEN
    RAISE EXCEPTION 'Data API request hook is absent';
  END IF;

  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', student,
      'app_metadata', jsonb_build_object('account_type', 'student'))::text, true);
  FOR request IN SELECT * FROM (VALUES
    ('table', 'SELECT id FROM public.profiles LIMIT 1'),
    ('view', 'SELECT 1 FROM public.comp_team_view LIMIT 1'),
    ('definer RPC', 'SELECT 1 FROM public.list_coaches_minimal() LIMIT 1')
  ) AS resources(kind, statement) LOOP
    BEGIN
      PERFORM public.data_api_guard();
      EXECUTE request.statement;
      RAISE EXCEPTION 'Student claims reached a Data API %', request.kind;
    EXCEPTION WHEN SQLSTATE 'PGRST' THEN
      GET STACKED DIAGNOSTICS response = MESSAGE_TEXT, details = PG_EXCEPTION_DETAIL;
      IF response::jsonb->>'code' IS DISTINCT FROM 'CD403'
        OR details::jsonb->>'status' IS DISTINCT FROM '403'
        OR details::jsonb #>> '{headers,X-CD-Guard}' IS DISTINCT FROM 'student' THEN
        RAISE EXCEPTION 'Unexpected student denial for a Data API %', request.kind;
      END IF;
    END;
  END LOOP;

  -- User metadata does not classify a session as a student.
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', coach,
      'user_metadata', jsonb_build_object('account_type', 'student'))::text, true);
  PERFORM public.data_api_guard();
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = coach) THEN
    RAISE EXCEPTION 'Coach session could not read its profile';
  END IF;
END;
$test$;

SET LOCAL ROLE coach_app;
DO $test$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object(
    'role', 'coach_app', 'iss', 'https://kms.vercel.com/cee292e6-a611-4282-8b6d-04ae1c3f71f3',
    'iat', 1000, 'exp', 1300
  )::text, true);
  PERFORM public.data_api_guard();
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = current_setting('coach_test.boundary_coach')::uuid) THEN
    RAISE EXCEPTION 'Workload session could not read the coach fixture';
  END IF;
END;
$test$;

SET LOCAL ROLE authenticated;
DO $test$
DECLARE
  document uuid := current_setting('coach_test.boundary_document')::uuid;
  student uuid := current_setting('coach_test.boundary_student')::uuid;
  coach uuid := current_setting('coach_test.boundary_coach')::uuid;
  admin_user uuid := current_setting('coach_test.boundary_admin')::uuid;
  library_path text := 'library/' || document::text || '.pdf';
  attachment_path text := document::text || '/boundary-fixture.txt';
  target_bucket text;
  library_user uuid;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_policy
    WHERE polrelid = 'storage.objects'::regclass AND polname = 'student_no_storage'
      AND NOT polpermissive AND polcmd = '*'
      AND polroles = ARRAY[('authenticated'::regrole)::oid]
      AND polqual IS NOT NULL AND polwithcheck IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Student Storage policy is missing a restrictive check';
  END IF;

  -- Storage executes its own RLS checks without calling the Data API hook.
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', student,
      'app_metadata', jsonb_build_object('account_type', 'student'))::text, true);
  IF EXISTS (SELECT FROM public.coach_library_documents WHERE id = document) THEN
    RAISE EXCEPTION 'Student read coach library metadata through RLS';
  END IF;
  IF EXISTS (
    SELECT FROM storage.objects
    WHERE (bucket_id = 'coach-library' AND name = library_path)
      OR (bucket_id = 'messages' AND name = attachment_path)
  ) THEN
    RAISE EXCEPTION 'Student read a private Storage fixture';
  END IF;

  FOREACH target_bucket IN ARRAY ARRAY['coach-library', 'messages'] LOOP
    BEGIN
      INSERT INTO storage.objects (bucket_id, name) VALUES (target_bucket, attachment_path || '-write');
      RAISE EXCEPTION 'Student wrote an object to %', target_bucket;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  -- A profile requirement also protects metadata and library bytes if a
  -- signed-in account lacks the student claim and has no coach profile.
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', student)::text, true);
  IF EXISTS (SELECT FROM public.coach_library_documents WHERE id = document) OR EXISTS (
    SELECT FROM storage.objects WHERE bucket_id = 'coach-library' AND name = library_path
  ) THEN
    RAISE EXCEPTION 'A session without a profile could read the coach library';
  END IF;

  FOREACH library_user IN ARRAY ARRAY[coach, admin_user] LOOP
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('role', 'authenticated', 'sub', library_user)::text, true);
    IF NOT EXISTS (SELECT FROM public.coach_library_documents WHERE id = document) OR NOT EXISTS (
      SELECT FROM storage.objects WHERE bucket_id = 'coach-library' AND name = library_path
    ) THEN
      RAISE EXCEPTION 'Coach or admin session lost access to the coach library';
    END IF;
  END LOOP;
END;
$test$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
ROLLBACK;
