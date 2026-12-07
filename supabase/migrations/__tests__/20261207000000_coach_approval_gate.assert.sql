\set ON_ERROR_STOP on
-- Use a disposable replay or preview. All assertion fixtures roll back.
BEGIN;

SELECT gen_random_uuid() AS new_coach,
       gen_random_uuid() AS invited_coach,
       gen_random_uuid() AS admin_user,
       gen_random_uuid() AS student_user,
       gen_random_uuid() AS blocked_competitor,
       gen_random_uuid() AS approved_competitor \gset
SELECT set_config('coach_test.new_coach', :'new_coach', true),
       set_config('coach_test.invited_coach', :'invited_coach', true),
       set_config('coach_test.admin_user', :'admin_user', true),
       set_config('coach_test.student_user', :'student_user', true),
       set_config('coach_test.blocked_competitor', :'blocked_competitor', true),
       set_config('coach_test.approved_competitor', :'approved_competitor', true) \g /dev/null

INSERT INTO auth.users (id, email, invited_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  (:'new_coach', :'new_coach' || '@fixture.invalid', NULL,
    '{"provider":"email"}', '{"organization_type":"School","registration_meta":{}}'),
  (:'invited_coach', :'invited_coach' || '@fixture.invalid', now(), '{"provider":"email"}', '{}'),
  (:'admin_user', :'admin_user' || '@fixture.invalid', now(), '{"provider":"email"}', '{}'),
  (:'student_user', :'student_user' || '@fixture.invalid', NULL, '{"provider":"email","account_type":"student"}', '{}');
UPDATE public.profiles SET role = 'admin' WHERE id = :'admin_user';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'new_coach', 'role', 'authenticated')::text, true) \g /dev/null
DO $test$
DECLARE
  generated_token text;
  generated_expiry timestamptz;
BEGIN
  INSERT INTO public.competitors (id, coach_id, first_name, last_name)
  VALUES (current_setting('coach_test.blocked_competitor')::uuid,
          current_setting('coach_test.new_coach')::uuid, 'Fixture', 'Pending')
  RETURNING profile_update_token, profile_update_token_expires INTO generated_token, generated_expiry;
  IF generated_token IS NOT NULL OR generated_expiry IS NOT NULL THEN
    RAISE EXCEPTION 'Competitor insert still mints a profile link';
  END IF;
END;
$test$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '{}', true) \g /dev/null
INSERT INTO public.competitors (id, coach_id, first_name, last_name)
VALUES (:'approved_competitor', :'invited_coach', 'Fixture', 'Invited');

DO $test$
DECLARE
  new_coach uuid := current_setting('coach_test.new_coach')::uuid;
  invited_coach uuid := current_setting('coach_test.invited_coach')::uuid;
BEGIN
  IF (SELECT is_approved FROM public.profiles WHERE id = new_coach) IS DISTINCT FROM false
    OR (SELECT is_approved FROM public.profiles WHERE id = invited_coach) IS DISTINCT FROM true
  THEN
    RAISE EXCEPTION 'Auth user creation set the wrong coach approval defaults';
  END IF;

  BEGIN
    UPDATE public.profiles SET is_approved = true, disabled_at = now() WHERE id = invited_coach;
    RAISE EXCEPTION 'The profile constraint allowed a disabled and approved coach';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$test$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'new_coach', 'role', 'authenticated')::text, true) \g /dev/null
DO $test$
BEGIN
  BEGIN
    UPDATE public.profiles SET disabled_at = now() WHERE id = current_setting('coach_test.new_coach')::uuid;
    RAISE EXCEPTION 'Authenticated coach changed disabled_at';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF EXISTS (SELECT FROM public.regenerate_competitor_profile_link(
    current_setting('coach_test.blocked_competitor')::uuid
  )) THEN
    RAISE EXCEPTION 'Unapproved coach regenerated a profile link';
  END IF;
END;
$test$;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'invited_coach', 'role', 'authenticated')::text, true) \g /dev/null
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.regenerate_competitor_profile_link(
    current_setting('coach_test.approved_competitor')::uuid
  ) WHERE profile_update_token IS NOT NULL
      AND profile_update_token_expires = now() + interval '7 days') <> 1 THEN
    RAISE EXCEPTION 'Approved coach did not receive one seven-day link';
  END IF;
END;
$test$;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'admin_user', 'role', 'authenticated')::text, true) \g /dev/null
DO $test$
BEGIN
  IF EXISTS (SELECT FROM public.regenerate_competitor_profile_link(
    current_setting('coach_test.blocked_competitor')::uuid, current_setting('coach_test.new_coach')::uuid
  )) OR (SELECT count(*) FROM public.regenerate_competitor_profile_link(
    current_setting('coach_test.approved_competitor')::uuid, current_setting('coach_test.invited_coach')::uuid
  )) <> 1 THEN
    RAISE EXCEPTION 'Admin acting-coach regeneration did not enforce coach approval';
  END IF;
END;
$test$;

SET LOCAL ROLE coach_app;
SELECT set_config('request.jwt.claims', '{"role":"coach_app"}', true) \g /dev/null
DO $test$
BEGIN
  BEGIN
    INSERT INTO public.student_activations (competitor_id, token_hash, expires_at)
    VALUES (current_setting('coach_test.blocked_competitor')::uuid, repeat('a', 64), now() + interval '7 days');
    RAISE EXCEPTION 'Unapproved coach received a student activation';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE '%row-level security%' THEN RAISE; END IF;
  END;
END;
$test$;
INSERT INTO public.student_activations (competitor_id, token_hash, expires_at)
VALUES (:'approved_competitor', repeat('b', 64), now() + interval '7 days');

SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{"role":"coach_admin"}', true) \g /dev/null
DO $test$
DECLARE
  approved_competitor uuid := current_setting('coach_test.approved_competitor')::uuid;
  student_user uuid := current_setting('coach_test.student_user')::uuid;
  saved_handle text;
  saved_user uuid;
BEGIN
  INSERT INTO public.game_handles (handle, owner_kind, owner_id)
  VALUES ('cg-z9y8x7', 'competitor', approved_competitor);
  SELECT handle INTO saved_handle FROM public.game_handles
  WHERE owner_kind = 'competitor' AND owner_id = approved_competitor;
  IF saved_handle IS DISTINCT FROM 'cg-z9y8x7' THEN
    RAISE EXCEPTION 'Admin workload could not read the reserved game handle';
  END IF;

  UPDATE public.competitors SET game_handle = saved_handle
  WHERE id = approved_competitor AND game_handle IS NULL
  RETURNING game_handle INTO saved_handle;
  IF saved_handle IS DISTINCT FROM 'cg-z9y8x7' THEN
    RAISE EXCEPTION 'Admin workload could not assign the reserved game handle';
  END IF;

  UPDATE public.competitors SET auth_user_id = student_user
  WHERE id = approved_competitor AND auth_user_id IS NULL
  RETURNING auth_user_id INTO saved_user;
  IF saved_user IS DISTINCT FROM student_user THEN
    RAISE EXCEPTION 'Admin workload could not provision the linked student Auth account';
  END IF;

  BEGIN
    INSERT INTO public.student_activations (competitor_id, token_hash, expires_at)
    VALUES (current_setting('coach_test.blocked_competitor')::uuid, repeat('1', 64), now() + interval '7 days');
    RAISE EXCEPTION 'Admin minted an activation for an unapproved coach';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE '%row-level security%' THEN RAISE; END IF;
  END;

  INSERT INTO public.student_activations (competitor_id, token_hash, expires_at)
  VALUES (approved_competitor, repeat('2', 64), now() + interval '7 days');
END;
$test$;

SET LOCAL ROLE coach_student;
SELECT set_config('request.jwt.claims', '{"role":"coach_student"}', true) \g /dev/null
DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.profiles
    WHERE id = current_setting('coach_test.invited_coach')::uuid AND is_approved
  ) THEN
    RAISE EXCEPTION 'Student workload could not read approved coach through RLS';
  END IF;
END;
$test$;
RESET ROLE;

DO $test$
BEGIN
  IF NOT has_table_privilege('coach_admin', 'public.student_activations', 'INSERT')
    OR has_table_privilege('coach_admin', 'public.student_activations', 'SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_any_column_privilege('coach_admin', 'public.student_activations', 'SELECT,UPDATE,REFERENCES')
  THEN
    RAISE EXCEPTION 'Unexpected admin activation privileges';
  END IF;
  IF has_table_privilege('anon', 'public.profiles', 'SELECT')
    OR has_any_column_privilege('anon', 'public.profiles', 'SELECT')
    OR EXISTS (
      SELECT FROM pg_class c
      CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
      WHERE c.oid = 'public.profiles'::regclass AND acl.grantee = 0 AND acl.privilege_type = 'SELECT'
    )
    OR EXISTS (
      SELECT FROM pg_attribute a
      CROSS JOIN LATERAL aclexplode(a.attacl) acl
      WHERE a.attrelid = 'public.profiles'::regclass AND acl.grantee = 0 AND acl.privilege_type = 'SELECT'
    )
    OR EXISTS (
      SELECT FROM pg_attribute
      WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped
        AND has_column_privilege('coach_student', attrelid, attnum, 'SELECT')
            IS DISTINCT FROM (attname IN ('id', 'is_approved'))
    )
  THEN
    RAISE EXCEPTION 'Unexpected approval column privileges';
  END IF;

  IF EXISTS (
    SELECT FROM public.profiles p
    WHERE p.role = 'coach' AND p.registration_meta->>'version' = '2' AND p.is_approved
      AND NOT EXISTS (
        SELECT FROM public.activity_logs a
        WHERE a.user_id = p.id AND a.action = 'coach_registration_email_sent' AND a.metadata->>'kind' = 'welcome'
      )
  ) THEN
    RAISE EXCEPTION 'Unreceipted v2 coach kept approval after backfill';
  END IF;
END;
$test$;

ROLLBACK;
