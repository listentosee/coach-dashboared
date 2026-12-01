-- Run only in an isolated replay. All synthetic fixtures roll back.
BEGIN;

DO $assert$
DECLARE
  coach_a uuid := gen_random_uuid();
  coach_b uuid := gen_random_uuid();
  admin_user uuid := gen_random_uuid();
  student_a uuid;
  student_b uuid;
  original_token text;
  next_token text;
  next_expiry timestamptz;
  recomputed_status text;
  v_guard_events integer;
BEGIN
  SELECT count(*) INTO v_guard_events
  FROM information_schema.triggers
  WHERE event_object_schema = 'public'
    AND event_object_table = 'competitors'
    AND trigger_name = 'guard_competitor_server_owned_writes'
    AND action_timing = 'BEFORE'
    AND event_manipulation IN ('INSERT', 'UPDATE');

  IF v_guard_events <> 2 THEN
    RAISE EXCEPTION 'Expected identity-aware BEFORE INSERT and UPDATE competitor guard';
  END IF;

  IF has_function_privilege('anon', 'public.regenerate_competitor_profile_link(uuid, uuid)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.recompute_owned_competitor_status(uuid)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.guard_competitor_server_owned_writes()', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.regenerate_competitor_profile_link(uuid, uuid)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.recompute_owned_competitor_status(uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Unexpected competitor workflow routine privileges';
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.agreements', 'SELECT')
    OR has_table_privilege('authenticated', 'public.agreements', 'INSERT')
    OR has_table_privilege('authenticated', 'public.agreements', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.agreements', 'DELETE')
    OR has_table_privilege('authenticated', 'public.agreements', 'TRUNCATE')
    OR NOT has_table_privilege('authenticated', 'public.competitors', 'DELETE')
    OR has_table_privilege('authenticated', 'public.profiles', 'DELETE')
  THEN
    RAISE EXCEPTION 'Existing agreement or deletion permissions changed';
  END IF;

  INSERT INTO auth.users (id, email)
  VALUES (coach_a, coach_a::text || '@fixture.invalid'),
         (coach_b, coach_b::text || '@fixture.invalid'),
         (admin_user, admin_user::text || '@fixture.invalid');
  UPDATE public.profiles SET role = 'admin' WHERE id = admin_user;

  INSERT INTO public.competitors (coach_id, first_name, last_name)
  VALUES (coach_b, 'Fixture', 'Other')
  RETURNING id INTO student_b;

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', coach_a, 'role', 'authenticated')::text,
    true
  );

  INSERT INTO public.competitors (
    coach_id, first_name, last_name, grade, gender, race, ethnicity,
    level_of_technology, years_competing, is_18_or_over, email_school
  )
  VALUES (
    coach_a, 'Fixture', 'Student', '12', 'fixture', 'fixture', 'fixture',
    'fixture', 0, true, 'fixture-student@example.invalid'
  )
  RETURNING id, profile_update_token, status INTO student_a, original_token, recomputed_status;

  IF original_token IS NULL OR recomputed_status IS DISTINCT FROM 'profile' THEN
    RAISE EXCEPTION 'Owner insert did not receive the generated token and derived status';
  END IF;

  BEGIN
    UPDATE public.competitors SET status = 'complete' WHERE id = student_a;
    RAISE EXCEPTION 'Expected server-owned status denial';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.competitors
    SET participation_agreement_date = now(), media_release_date = now()
    WHERE id = student_a;
    RAISE EXCEPTION 'Expected server-owned consent denial';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.competitors SET game_platform_id = 'fixture-unverified' WHERE id = student_a;
    RAISE EXCEPTION 'Expected server-owned platform denial';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.competitors
    SET parent_email_is_valid = true, parent_email_validated_at = now(), parent_email_invalid_reason = 'fixture'
    WHERE id = student_a;
    RAISE EXCEPTION 'Expected server-owned guardian validation denial';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.competitors
    SET profile_update_token = 'fixture', profile_update_token_expires = now()
    WHERE id = student_a;
    RAISE EXCEPTION 'Expected server-owned token denial';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.competitors SET coach_id = coach_b WHERE id = student_a;
    RAISE EXCEPTION 'Expected owner reassignment denial';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF EXISTS (SELECT 1 FROM public.regenerate_competitor_profile_link(student_b)) THEN
    RAISE EXCEPTION 'Rotation returned another coach''s competitor';
  END IF;

  SELECT r.profile_update_token, r.profile_update_token_expires
  INTO next_token, next_expiry
  FROM public.regenerate_competitor_profile_link(student_a) r;

  IF next_token IS NULL OR next_token = original_token
    OR next_expiry IS DISTINCT FROM now() + interval '7 days'
  THEN
    RAISE EXCEPTION 'Owner did not receive a newly generated seven-day token';
  END IF;

  UPDATE public.competitors SET first_name = 'Updated fixture', email_school = NULL
  WHERE id = student_a
  RETURNING status INTO recomputed_status;

  IF recomputed_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Owner edit did not rederive status';
  END IF;

  SELECT public.recompute_owned_competitor_status(student_a) INTO recomputed_status;
  IF recomputed_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Owner maintenance did not recompute status';
  END IF;

  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', admin_user, 'role', 'authenticated')::text,
    true
  );
  IF EXISTS (SELECT 1 FROM public.regenerate_competitor_profile_link(student_a, coach_b))
    OR NOT EXISTS (SELECT 1 FROM public.regenerate_competitor_profile_link(student_a, coach_a))
  THEN
    RAISE EXCEPTION 'Administrator rotation did not honor the supplied coach context';
  END IF;

  SET LOCAL ROLE service_role;
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"service_role"}', true);

  UPDATE public.competitors
  SET parent_email = 'fixture-guardian@example.invalid', parent_email_is_valid = true,
      parent_email_validated_at = now(), parent_email_invalid_reason = NULL,
      game_platform_id = 'fixture-authorized', participation_agreement_date = now(), status = 'complete'
  WHERE id = student_a;

  PERFORM public.job_queue_enqueue(
    'game_platform_onboard_competitors',
    pg_catalog.jsonb_build_object('competitorIds', pg_catalog.jsonb_build_array(student_a), 'coachId', coach_a)
  );
  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id)
  VALUES (coach_a, 'data_disclosed_game_platform', 'competitor', student_a);

  IF NOT EXISTS (
    SELECT 1 FROM public.competitors
    WHERE id = student_a AND parent_email_is_valid AND game_platform_id = 'fixture-authorized'
      AND participation_agreement_date IS NOT NULL AND status = 'complete'
  ) THEN
    RAISE EXCEPTION 'Authorized workflow-managed fields did not persist';
  END IF;

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', coach_a, 'role', 'authenticated')::text,
    true
  );

  UPDATE public.competitors SET parent_email = 'FIXTURE-GUARDIAN@EXAMPLE.INVALID' WHERE id = student_a;
  IF NOT EXISTS (SELECT 1 FROM public.competitors WHERE id = student_a AND parent_email_is_valid) THEN
    RAISE EXCEPTION 'Unchanged normalized address should preserve verification';
  END IF;

  UPDATE public.competitors SET parent_email = 'new-fixture-guardian@example.invalid' WHERE id = student_a;
  IF NOT EXISTS (
    SELECT 1 FROM public.competitors
    WHERE id = student_a AND parent_email_is_valid IS NULL
      AND parent_email_validated_at IS NULL AND parent_email_invalid_reason IS NULL
  ) THEN
    RAISE EXCEPTION 'Changed address should clear server-owned validation state';
  END IF;
END
$assert$;

ROLLBACK;
