\set ON_ERROR_STOP on
-- Run on an isolated preview or local database with SET ROLE access. Fixtures roll back.
BEGIN;

SELECT gen_random_uuid() AS fixture_id \gset
SELECT gen_random_uuid() AS invited_id \gset
SELECT set_config('coach_test.fixture_id', :'fixture_id', true);
SELECT set_config('coach_test.invited_id', :'invited_id', true);

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES (:'fixture_id', :'fixture_id' || '@profile-state.invalid',
  '{"provider":"email","providers":["email"]}', '{"organization_type":"School","registration_meta":{}}');
INSERT INTO auth.users (id, email, invited_at, raw_app_meta_data, raw_user_meta_data)
VALUES (:'invited_id', :'invited_id' || '@profile-state.invalid', now(),
  '{"provider":"email","providers":["email"]}', '{"organization_type":"School","registration_meta":{}}');

-- Exercise each server role with an existing profile and no auth schema USAGE.
SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $test$
DECLARE
  fixture uuid := current_setting('coach_test.fixture_id')::uuid;
BEGIN
  UPDATE public.profiles SET full_name = 'Workload Fixture'
  WHERE id = fixture;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'coach_app could not update the registered profile';
  END IF;
END;
$test$;
SET LOCAL ROLE coach_admin;
DO $test$
BEGIN
  UPDATE public.profiles SET must_change_password = true
  WHERE id = current_setting('coach_test.fixture_id')::uuid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'coach_admin could not set the password flag';
  END IF;
END;
$test$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $test$
DECLARE
  fixture uuid := current_setting('coach_test.fixture_id')::uuid;
  invited uuid := current_setting('coach_test.invited_id')::uuid;
  flag text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = fixture
      AND must_change_password AND coach_registration_pending AND full_name = 'Workload Fixture'
  ) THEN RAISE EXCEPTION 'Registration profile flags or workload write missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = invited
      AND NOT must_change_password AND NOT coach_registration_pending
  ) THEN RAISE EXCEPTION 'An invited user inherited self-registration flags'; END IF;

  IF EXISTS (
    SELECT 1 FROM auth.users WHERE id IN (fixture, invited)
      AND raw_app_meta_data ?| ARRAY['must_change_password', 'coach_registration_pending']
  ) THEN RAISE EXCEPTION 'New account-state flags appeared in Auth'; END IF;

  FOREACH flag IN ARRAY ARRAY['must_change_password', 'coach_registration_pending'] LOOP
    IF NOT has_column_privilege('authenticated', 'public.profiles', flag, 'SELECT')
      OR has_column_privilege('authenticated', 'public.profiles', flag, 'INSERT')
      OR has_column_privilege('authenticated', 'public.profiles', flag, 'UPDATE')
      OR has_column_privilege('anon', 'public.profiles', flag, 'SELECT, INSERT, UPDATE') THEN
      RAISE EXCEPTION 'Unexpected client privilege for %', flag;
    END IF;
  END LOOP;
END;
$test$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'fixture_id', 'role', 'authenticated')::text, true);
DO $test$
DECLARE
  fixture uuid := current_setting('coach_test.fixture_id')::uuid;
BEGIN
  BEGIN
    UPDATE public.profiles SET must_change_password = false WHERE id = fixture;
    RAISE EXCEPTION 'Authenticated user changed must_change_password';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.profiles SET coach_registration_pending = false WHERE id = fixture;
    RAISE EXCEPTION 'Authenticated user changed coach_registration_pending';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE public.profiles SET first_name = 'Allowed' WHERE id = fixture;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ordinary own-profile edit was denied'; END IF;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = fixture;
    RAISE EXCEPTION 'Existing privilege guard was bypassed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
RESET ROLE;

-- Prove the trigger still refuses both flags independently of the column ACL.
GRANT UPDATE (must_change_password, coach_registration_pending) ON public.profiles TO authenticated;
SET LOCAL ROLE authenticated;
DO $test$
DECLARE
  fixture uuid := current_setting('coach_test.fixture_id')::uuid;
BEGIN
  BEGIN
    UPDATE public.profiles SET must_change_password = false WHERE id = fixture;
    RAISE EXCEPTION 'Expected password flag guard';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Profile authorization fields are server-managed' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.profiles SET coach_registration_pending = false WHERE id = fixture;
    RAISE EXCEPTION 'Expected registration flag guard';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Profile authorization fields are server-managed' THEN RAISE; END IF;
  END;
END;
$test$;
RESET ROLE;

ROLLBACK;
