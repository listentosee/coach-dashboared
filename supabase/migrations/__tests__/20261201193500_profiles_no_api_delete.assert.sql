-- Run after the profile privilege migration on a disposable or preview database.
-- All fixtures roll back.
BEGIN;

DO $$
DECLARE
  coach_id uuid := gen_random_uuid();
  competitor_id uuid := gen_random_uuid();
  service_profile_id uuid := gen_random_uuid();
  api_role name;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon'::name, 'authenticated'::name] LOOP
    IF pg_catalog.has_table_privilege(api_role, 'public.profiles', 'DELETE')
      OR pg_catalog.has_table_privilege(api_role, 'public.profiles', 'TRUNCATE')
    THEN
      RAISE EXCEPTION 'Destructive profile privileges remain for %', api_role;
    END IF;
  END LOOP;

  INSERT INTO auth.users (id) VALUES (coach_id), (service_profile_id);
  INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
  VALUES
    (coach_id, coach_id::text || '@profiles.invalid', 'Fixture Coach', 'Fixture', 'Coach', 'Fixture School'),
    (service_profile_id, service_profile_id::text || '@profiles.invalid', 'Fixture Service', 'Fixture', 'Service', 'Fixture School');

  INSERT INTO public.competitors (id, coach_id, first_name, last_name)
  VALUES (competitor_id, coach_id, 'Fixture', 'Competitor');

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', coach_id)::text,
    true
  );

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = coach_id AND school_name = 'Fixture School'
  ) THEN
    RAISE EXCEPTION 'Expected the coach to read their profile';
  END IF;

  UPDATE public.profiles SET school_name = 'Updated Fixture School' WHERE id = coach_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expected the coach to update their profile';
  END IF;

  BEGIN
    DELETE FROM public.profiles WHERE id = coach_id;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for an authenticated profile delete';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  RESET ROLE;
  PERFORM pg_catalog.set_config('request.jwt.claims', '{}', true);
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = coach_id AND school_name = 'Updated Fixture School'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.competitors WHERE id = competitor_id
  ) THEN
    RAISE EXCEPTION 'The profile update or preservation after delete denial failed';
  END IF;

  DELETE FROM auth.users WHERE id = coach_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expected to delete the Auth user';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = coach_id)
    OR EXISTS (SELECT 1 FROM public.competitors WHERE id = competitor_id)
  THEN
    RAISE EXCEPTION 'Auth user deletion did not cascade through the profile and competitor';
  END IF;

  SET LOCAL ROLE service_role;
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"service_role"}', true);
  DELETE FROM public.profiles WHERE id = service_profile_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expected the service role to delete a profile';
  END IF;
  RESET ROLE;
END $$;

ROLLBACK;
