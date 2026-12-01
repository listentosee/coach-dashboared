-- Synthetic identities only. Apply on a dev branch and roll back the fixtures.
BEGIN;

DO $$
DECLARE
  v_first_user uuid := gen_random_uuid();
  v_second_user uuid := gen_random_uuid();
  v_blank_id_user uuid := gen_random_uuid();
  v_supplied_id_user uuid := gen_random_uuid();
  v_registration_meta constant jsonb := '{"experience":"fixture","participated_before":false}';
BEGIN
  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (
    v_first_user,
    v_first_user::text || '@coach-registration.invalid',
    jsonb_build_object(
      'role', 'admin',
      'is_approved', true,
      'first_name', 'Fixture',
      'last_name', 'Coach',
      'school_name', 'Fixture School',
      'organization_type', 'school',
      'registration_meta', v_registration_meta
    )
  );

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_first_user AND role = 'coach' AND is_approved
  ) OR public.is_admin(v_first_user) THEN
    RAISE EXCEPTION 'New profiles must use the server-controlled coach role and approval policy';
  END IF;

  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES
    (v_second_user, v_second_user::text || '@coach-registration.invalid', '{"is_approved":false}'),
    (v_blank_id_user, v_blank_id_user::text || '@coach-registration.invalid', '{"monday_coach_id":""}');

  IF (
    SELECT count(*) FROM public.profiles
    WHERE id IN (v_first_user, v_second_user, v_blank_id_user) AND monday_coach_id IS NULL
  ) <> 3 THEN
    RAISE EXCEPTION 'Missing and blank Monday IDs must allow independent profile rows with NULL IDs';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_second_user AND is_approved
  ) THEN
    RAISE EXCEPTION 'Client metadata must not override server approval';
  END IF;

  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (
    v_supplied_id_user,
    v_supplied_id_user::text || '@coach-registration.invalid',
    '{"monday_coach_id":"fixture-client-id"}'
  );

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_supplied_id_user AND monday_coach_id IS NULL
  ) THEN
    RAISE EXCEPTION 'A client-supplied Monday ID must be ignored';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_first_user
      AND organization_type = 'school'
      AND registration_meta = v_registration_meta
  ) THEN
    RAISE EXCEPTION 'Coach registration metadata was not copied to the profile';
  END IF;
END
$$;

ROLLBACK;
