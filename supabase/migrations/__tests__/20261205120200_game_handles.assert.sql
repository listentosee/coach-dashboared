\set ON_ERROR_STOP on
-- Run against a disposable replay or preview. Roll back all fixture writes.
BEGIN;

DO $test$
DECLARE
  api_role text;
  privilege text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.game_handles'::regclass)
      OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.game_handles'::regclass) <> 2
      OR NOT EXISTS (
        SELECT FROM pg_policy WHERE polrelid = 'public.game_handles'::regclass
          AND polname = 'central_app_select_game_handles' AND polcmd = 'r'
          AND polroles = ARRAY[('coach_app'::regrole)::oid]
      )
      OR NOT EXISTS (
        SELECT FROM pg_policy WHERE polrelid = 'public.game_handles'::regclass
          AND polname = 'central_app_insert_game_handles' AND polcmd = 'a'
          AND polroles = ARRAY[('coach_app'::regrole)::oid]
      ) THEN
    RAISE EXCEPTION 'Unexpected game handle RLS or policy contract';
  END IF;

  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'coach_app'] LOOP
    FOREACH privilege IN ARRAY ARRAY[
      'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'
    ] LOOP
      IF has_table_privilege(api_role, 'public.game_handles', privilege)
        IS DISTINCT FROM (api_role = 'coach_app' AND privilege IN ('SELECT', 'INSERT')) THEN
        RAISE EXCEPTION 'Unexpected game handle table ACL for % %', api_role, privilege;
      END IF;
    END LOOP;
  END LOOP;

  IF has_any_column_privilege('anon', 'public.game_handles', 'SELECT,INSERT,UPDATE,REFERENCES')
    OR has_any_column_privilege('authenticated', 'public.game_handles', 'SELECT,INSERT,UPDATE,REFERENCES')
    OR has_column_privilege('authenticated', 'public.profiles', 'game_handle', 'INSERT,UPDATE')
    OR NOT has_column_privilege('coach_app', 'public.competitors', 'game_handle', 'UPDATE')
    OR NOT has_column_privilege('coach_app', 'public.profiles', 'game_handle', 'UPDATE') THEN
    RAISE EXCEPTION 'Unexpected game handle column ACL';
  END IF;
END;
$test$;

SELECT gen_random_uuid() AS game_fixture_coach, gen_random_uuid() AS game_fixture_competitor \gset
SELECT set_config('coach_test.game_fixture_coach', :'game_fixture_coach', true),
       set_config('coach_test.game_fixture_competitor', :'game_fixture_competitor', true) \gset

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES (:'game_fixture_coach', :'game_fixture_coach' || '@example.invalid',
  '{"provider":"email","providers":["email"]}', '{"organization_type":"School","registration_meta":{}}');
INSERT INTO public.competitors (id, coach_id, first_name, last_name)
VALUES (:'game_fixture_competitor', :'game_fixture_coach', 'Fixture', 'Competitor');

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'game_fixture_coach', 'role', 'authenticated')::text, true) \gset

DO $test$
DECLARE
  competitor uuid := current_setting('coach_test.game_fixture_competitor')::uuid;
  coach uuid := current_setting('coach_test.game_fixture_coach')::uuid;
BEGIN
  UPDATE public.competitors SET first_name = 'Allowed' WHERE id = competitor;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ordinary owned competitor update did not run'; END IF;

  BEGIN
    UPDATE public.competitors SET game_handle = 'cg-ab2cd3' WHERE id = competitor;
    RAISE EXCEPTION 'Authenticated coach changed a server-owned game handle';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Competitor workflow fields are server-managed' THEN RAISE; END IF;
  END;

  BEGIN
    INSERT INTO public.competitors (coach_id, first_name, last_name, game_handle)
    VALUES (coach, 'Fixture', 'Competitor', 'cg-ab2cd3');
    RAISE EXCEPTION 'Authenticated coach inserted a server-owned game handle';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Competitor workflow fields are server-managed' THEN RAISE; END IF;
  END;
END;
$test$;

SET LOCAL ROLE coach_app;
DO $test$
DECLARE
  competitor uuid := current_setting('coach_test.game_fixture_competitor')::uuid;
  coach uuid := current_setting('coach_test.game_fixture_coach')::uuid;
BEGIN
  INSERT INTO public.game_handles (handle, owner_kind, owner_id)
  VALUES ('cg-ab2cd3', 'competitor', competitor), ('cg-de4fg5', 'coach', coach);

  IF (SELECT count(*) FROM public.game_handles WHERE handle IN ('cg-ab2cd3', 'cg-de4fg5')) <> 2 THEN
    RAISE EXCEPTION 'coach_app could not read both new reservations';
  END IF;

  BEGIN
    INSERT INTO public.game_handles (handle, owner_kind, owner_id) VALUES ('cg-ab1cd0', 'coach', gen_random_uuid());
    RAISE EXCEPTION 'Invalid handle format was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.game_handles (handle, owner_kind, owner_id) VALUES ('cg-ab2cd3', 'coach', gen_random_uuid());
    RAISE EXCEPTION 'Registry accepted a duplicate handle across owner kinds';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.game_handles (handle, owner_kind, owner_id) VALUES ('cg-fg5hj6', 'competitor', competitor);
    RAISE EXCEPTION 'Registry accepted two handles for one owner';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.competitors SET game_handle = 'cg-de4fg5' WHERE id = competitor;
    RAISE EXCEPTION 'Competitor accepted a reservation belonging to a coach';
  EXCEPTION WHEN foreign_key_violation THEN
    IF SQLERRM <> 'Game handle reservation does not match its owner' THEN RAISE; END IF;
  END;

  UPDATE public.competitors SET game_handle = 'cg-ab2cd3' WHERE id = competitor;
  IF NOT FOUND THEN RAISE EXCEPTION 'coach_app could not assign the competitor handle'; END IF;
  UPDATE public.profiles SET game_handle = 'cg-de4fg5' WHERE id = coach;
  IF NOT FOUND THEN RAISE EXCEPTION 'coach_app could not assign the coach handle'; END IF;

  BEGIN
    UPDATE public.competitors SET game_handle = NULL WHERE id = competitor;
    RAISE EXCEPTION 'The competitor game handle could be cleared';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Assigned game handles are immutable' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.profiles SET game_handle = 'cg-ab2cd3' WHERE id = coach;
    RAISE EXCEPTION 'The coach game handle could be changed';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Assigned game handles are immutable' THEN RAISE; END IF;
  END;

  IF NOT EXISTS (SELECT FROM public.competitors WHERE id = competitor AND game_handle = 'cg-ab2cd3')
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = coach AND game_handle = 'cg-de4fg5') THEN
    RAISE EXCEPTION 'Assigned game handles did not persist';
  END IF;
END;
$test$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $test$
BEGIN
  BEGIN
    UPDATE public.game_handles SET created_at = now() WHERE handle = 'cg-ab2cd3';
    RAISE EXCEPTION 'The registry allowed a privileged UPDATE';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Game handle reservations are permanent' THEN RAISE; END IF;
  END;
  BEGIN
    DELETE FROM public.game_handles WHERE handle = 'cg-ab2cd3';
    RAISE EXCEPTION 'The registry allowed a privileged DELETE';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Game handle reservations are permanent' THEN RAISE; END IF;
  END;
END;
$test$;

ROLLBACK;
