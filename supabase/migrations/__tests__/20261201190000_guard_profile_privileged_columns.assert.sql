-- Synthetic fixtures only. Run after the migration and roll back the fixtures.
BEGIN;

DO $$
DECLARE
  v_user uuid := gen_random_uuid();
  v_api_insert_user uuid := gen_random_uuid();
  v_auth_insert_user uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES (v_user, v_user::text || '@profile-guard.invalid');
  INSERT INTO auth.users (id) VALUES (v_api_insert_user);

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_user AND role = 'coach' AND is_approved
  ) THEN
    RAISE EXCEPTION 'Expected an approved coach fixture from the Auth trigger';
  END IF;

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user, 'role', 'authenticated')::text,
    true
  );

  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_user;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for a role change';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE public.profiles SET is_approved = false WHERE id = v_user;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for an approval change';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE public.profiles SET monday_coach_id = 'fixture-monday-id' WHERE id = v_user;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for a Monday association change';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  UPDATE public.profiles
  SET first_name = 'Fixture', role = role, is_approved = is_approved, monday_coach_id = monday_coach_id
  WHERE id = v_user;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_user AND first_name = 'Fixture'
  ) THEN
    RAISE EXCEPTION 'Expected an ordinary profile edit to succeed';
  END IF;

  INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
  VALUES (v_user, v_user::text || '@profile-guard.invalid', '', 'Fixture upsert', '', '')
  ON CONFLICT (id) DO UPDATE SET first_name = EXCLUDED.first_name;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_user AND first_name = 'Fixture upsert' AND role = 'coach' AND is_approved
  ) THEN
    RAISE EXCEPTION 'Expected profile upsert to preserve server-managed fields';
  END IF;

  BEGIN
    INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name, role)
    VALUES (v_user, v_user::text || '@profile-guard.invalid', '', '', '', '', 'admin')
    ON CONFLICT (id) DO UPDATE SET first_name = EXCLUDED.first_name;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for a privileged upsert proposal';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_api_insert_user, 'role', 'authenticated')::text,
    true
  );

  BEGIN
    INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name, role)
    VALUES (v_api_insert_user, v_api_insert_user::text || '@profile-guard.invalid', '', '', '', '', 'admin');
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for a non-coach profile insert';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name, is_approved)
    VALUES (v_api_insert_user, v_api_insert_user::text || '@profile-guard.invalid', '', '', '', '', true);
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for an approved profile insert';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name, monday_coach_id)
    VALUES (v_api_insert_user, v_api_insert_user::text || '@profile-guard.invalid', '', '', '', '', 'fixture-monday-id');
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for a Monday association on insert';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
  VALUES (v_api_insert_user, v_api_insert_user::text || '@profile-guard.invalid', '', '', '', '');

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_api_insert_user AND role = 'coach' AND is_approved IS FALSE AND monday_coach_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Expected an API-created coach profile with the default values';
  END IF;

  RESET ROLE;
  PERFORM pg_catalog.set_config('request.jwt.claims', '', true);

  UPDATE public.profiles SET role = 'admin' WHERE id = v_user;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_user AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Expected a trusted role change to succeed';
  END IF;

  INSERT INTO auth.users (id, email)
  VALUES (v_auth_insert_user, v_auth_insert_user::text || '@profile-guard.invalid');

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_auth_insert_user AND role = 'coach' AND is_approved
  ) THEN
    RAISE EXCEPTION 'Expected the Auth trigger to create an approved coach profile';
  END IF;
END
$$;

ROLLBACK;
