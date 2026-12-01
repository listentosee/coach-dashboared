-- Run on a disposable or preview database after the certificate session ACL migration.
-- Synthetic fixtures and their audit record are rolled back.
BEGIN;

DO $$
DECLARE
  admin_id uuid := gen_random_uuid();
  coach_a uuid := gen_random_uuid();
  coach_b uuid := gen_random_uuid();
  competitor_a uuid := gen_random_uuid();
  competitor_b uuid := gen_random_uuid();
  competitor_response_a uuid := gen_random_uuid();
  competitor_response_b uuid := gen_random_uuid();
  coach_response_a uuid := gen_random_uuid();
  coach_response_b uuid := gen_random_uuid();
  audit_entity uuid := gen_random_uuid();
  visible_competitor_responses integer;
  visible_coach_responses integer;
BEGIN
  INSERT INTO auth.users (id) VALUES (admin_id), (coach_a), (coach_b);
  INSERT INTO public.profiles (id, email, role, full_name, first_name, last_name, school_name)
  VALUES
    (admin_id, admin_id::text || '@certificates.invalid', 'admin', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture Admin School'),
    (coach_a, coach_a::text || '@certificates.invalid', 'coach', 'Fixture Coach A', 'Fixture', 'A', 'Fixture School A'),
    (coach_b, coach_b::text || '@certificates.invalid', 'coach', 'Fixture Coach B', 'Fixture', 'B', 'Fixture School B');

  INSERT INTO public.competitors (id, coach_id, first_name, last_name, email_school)
  VALUES
    (competitor_a, coach_a, 'Fixture', 'Student A', competitor_a::text || '@certificates.invalid'),
    (competitor_b, coach_b, 'Fixture', 'Student B', competitor_b::text || '@certificates.invalid');

  INSERT INTO public.survey_results (id, type, competitor_id, coach_profile_id, fillout_submission_id, results_jsonb)
  VALUES
    (competitor_response_a, 'competitor', competitor_a, NULL, competitor_response_a::text, '{"fixture":true}'),
    (competitor_response_b, 'competitor', competitor_b, NULL, competitor_response_b::text, '{"fixture":true}'),
    (coach_response_a, 'coach', NULL, coach_a, coach_response_a::text, '{"fixture":true}'),
    (coach_response_b, 'coach', NULL, coach_b, coach_response_b::text, '{"fixture":true}');

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', admin_id)::text, true
  );

  -- Exercise the same relations and required fields as the two PostgREST projections.
  SELECT count(*) INTO visible_competitor_responses
  FROM public.survey_results AS survey
  JOIN public.competitors AS competitor ON competitor.id = survey.competitor_id
  JOIN public.profiles AS coach ON coach.id = competitor.coach_id
  WHERE survey.id IN (competitor_response_a, competitor_response_b)
    AND competitor.first_name = 'Fixture'
    AND competitor.last_name IN ('Student A', 'Student B')
    AND competitor.email_school = competitor.id::text || '@certificates.invalid'
    AND coach.full_name IN ('Fixture Coach A', 'Fixture Coach B')
    AND coach.school_name IN ('Fixture School A', 'Fixture School B')
    AND survey.results_jsonb = '{"fixture":true}'::jsonb;

  SELECT count(*) INTO visible_coach_responses
  FROM public.survey_results AS survey
  JOIN public.profiles AS coach ON coach.id = survey.coach_profile_id
  WHERE survey.id IN (coach_response_a, coach_response_b)
    AND coach.full_name IN ('Fixture Coach A', 'Fixture Coach B')
    AND coach.school_name IN ('Fixture School A', 'Fixture School B')
    AND coach.email = coach.id::text || '@certificates.invalid';

  IF visible_competitor_responses <> 2 OR visible_coach_responses <> 2 THEN
    RAISE EXCEPTION 'Admin survey relations did not return both synthetic coaches';
  END IF;

  -- Use the same columns and minimal-return insert shape as AuditLogger.logAction.
  INSERT INTO public.activity_logs
    (user_id, action, entity_type, entity_id, metadata, ip_address, user_agent, created_at)
  VALUES (admin_id, 'certificate_generated', 'competitor_certificate', audit_entity,
    pg_catalog.jsonb_build_object('competitor_id', competitor_a), NULL, NULL, now());

  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', coach_a)::text, true
  );
  IF (SELECT count(*) FROM public.survey_results WHERE id IN (competitor_response_a, coach_response_a)) <> 2
    OR EXISTS (SELECT 1 FROM public.survey_results WHERE id IN (competitor_response_b, coach_response_b))
  THEN
    RAISE EXCEPTION 'Survey ownership did not admit only the current coach''s fixtures';
  END IF;

  RESET ROLE;
  IF NOT EXISTS (
    SELECT 1 FROM public.activity_logs
    WHERE user_id = admin_id AND action = 'certificate_generated' AND entity_id = audit_entity
      AND metadata = pg_catalog.jsonb_build_object('competitor_id', competitor_a)
  ) THEN
    RAISE EXCEPTION 'The stored certificate audit did not identify the verified admin';
  END IF;
END $$;

ROLLBACK;
