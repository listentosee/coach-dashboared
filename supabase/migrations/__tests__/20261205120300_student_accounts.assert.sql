\set ON_ERROR_STOP on
-- Run against a disposable replay or preview. Roll back all fixture writes.
BEGIN;

-- Task 1 creates this role after Task 5. Use an equivalent rollback-only
-- role when this assertion is run against the earlier migration checkpoint.
DO $test$
BEGIN
  IF to_regrole('coach_student') IS NULL THEN
    CREATE ROLE coach_student NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END;
$test$;

DO $test$
DECLARE
  api_role text;
  privilege text;
  column_name text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.student_activations'::regclass) THEN
    RAISE EXCEPTION 'Student activations RLS is disabled';
  END IF;

  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'coach_student', 'coach_app'] LOOP
    FOREACH privilege IN ARRAY ARRAY[
      'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'
    ] LOOP
      IF has_table_privilege(api_role, 'public.student_activations', privilege)
        IS DISTINCT FROM (api_role = 'coach_app' AND privilege IN ('SELECT', 'INSERT')) THEN
        RAISE EXCEPTION 'Unexpected student activations table ACL for % %', api_role, privilege;
      END IF;
    END LOOP;

    IF api_role <> 'coach_app' AND has_any_column_privilege(
      api_role, 'public.student_activations', 'SELECT,INSERT,UPDATE,REFERENCES'
    ) THEN
      RAISE EXCEPTION 'Unexpected student activations column ACL for %', api_role;
    END IF;
  END LOOP;

  FOREACH column_name IN ARRAY ARRAY['id', 'competitor_id', 'token_hash', 'expires_at', 'used_at', 'created_at'] LOOP
    IF has_column_privilege('coach_app', 'public.student_activations', column_name, 'UPDATE')
      IS DISTINCT FROM (column_name = 'used_at') THEN
      RAISE EXCEPTION 'Unexpected workload update privilege on %', column_name;
    END IF;
  END LOOP;
END;
$test$;

SELECT gen_random_uuid() AS account_fixture_coach,
       gen_random_uuid() AS account_fixture_student,
       gen_random_uuid() AS account_fixture_competitor \gset
SELECT set_config('coach_test.account_competitor', :'account_fixture_competitor', true) AS competitor_setting,
       set_config('coach_test.account_student', :'account_fixture_student', true) AS student_setting \gset

INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  (:'account_fixture_coach', :'account_fixture_coach' || '@example.invalid', NULL,
    '{"provider":"email","providers":["email"]}', '{"organization_type":"School","registration_meta":{}}'),
  (:'account_fixture_student', :'account_fixture_student' || '@example.invalid', now(),
    '{"provider":"email","providers":["email"],"account_type":"student"}', '{}');

INSERT INTO public.competitors (id, coach_id, first_name, last_name)
VALUES (:'account_fixture_competitor', :'account_fixture_coach', 'Fixture', 'Competitor');

DO $test$
DECLARE
  student uuid := current_setting('coach_test.account_student')::uuid;
BEGIN
  IF EXISTS (SELECT FROM public.profiles WHERE id = student) THEN
    RAISE EXCEPTION 'Student Auth signup created a coach profile';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.profiles p
    JOIN public.competitors c ON p.id = c.coach_id
    WHERE c.id = current_setting('coach_test.account_competitor')::uuid
      AND p.role = 'coach' AND p.is_approved AND p.coach_registration_pending AND p.must_change_password
  ) THEN
    RAISE EXCEPTION 'Coach signup lost its profile or registration flags';
  END IF;
END;
$test$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'account_fixture_coach', 'role', 'authenticated')::text, true) AS claims_setting \gset

DO $test$
DECLARE
  competitor uuid := current_setting('coach_test.account_competitor')::uuid;
  student uuid := current_setting('coach_test.account_student')::uuid;
  coach uuid := (current_setting('request.jwt.claims')::jsonb->>'sub')::uuid;
BEGIN
  UPDATE public.competitors SET first_name = 'Allowed' WHERE id = competitor;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ordinary owned competitor update did not run'; END IF;

  BEGIN
    UPDATE public.competitors SET auth_user_id = student WHERE id = competitor;
    RAISE EXCEPTION 'Authenticated coach changed a server-owned Auth link';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Competitor workflow fields are server-managed' THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO public.competitors (coach_id, first_name, last_name, auth_user_id)
    VALUES (coach, 'Fixture', 'Competitor', student);
    RAISE EXCEPTION 'Authenticated coach inserted a server-owned Auth link';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Competitor workflow fields are server-managed' THEN RAISE; END IF;
  END;
END;
$test$;

SET LOCAL ROLE coach_app;
DO $test$
DECLARE
  competitor uuid := current_setting('coach_test.account_competitor')::uuid;
  student uuid := current_setting('coach_test.account_student')::uuid;
  active_hash text := repeat('a', 64);
  expired_hash text := repeat('b', 64);
  affected integer;
BEGIN
  UPDATE public.competitors SET auth_user_id = student WHERE id = competitor AND auth_user_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'coach_app could not link the student Auth user'; END IF;

  BEGIN
    INSERT INTO public.student_activations (competitor_id, token_hash, expires_at)
    VALUES (competitor, repeat('a', 43), now() + interval '7 days');
    RAISE EXCEPTION 'Student activations accepted a plain token';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO public.student_activations (competitor_id, token_hash, expires_at)
  VALUES (competitor, active_hash, now() + interval '7 days'), (competitor, expired_hash, now() - interval '1 second');

  BEGIN
    UPDATE public.student_activations SET expires_at = now() WHERE token_hash = active_hash;
    RAISE EXCEPTION 'coach_app could change activation expiry';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE public.student_activations SET used_at = 'now'
  WHERE token_hash = active_hash AND used_at IS NULL AND expires_at > 'now';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION 'Workload could not redeem a valid activation'; END IF;

  UPDATE public.student_activations SET used_at = 'now'
  WHERE token_hash IN (active_hash, expired_hash) AND used_at IS NULL AND expires_at > 'now';
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'Workload redeemed an expired or used activation'; END IF;

  IF NOT EXISTS (
    SELECT FROM public.student_activations
    WHERE competitor_id = competitor AND token_hash = active_hash AND used_at = now()
  ) THEN RAISE EXCEPTION 'Activation did not use the transaction timestamp'; END IF;
END;
$test$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
SET LOCAL ROLE coach_student;
DO $test$
BEGIN
  BEGIN
    PERFORM 1 FROM public.student_activations LIMIT 1;
    RAISE EXCEPTION 'Student workload can read activation hashes';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
RESET ROLE;

ROLLBACK;
