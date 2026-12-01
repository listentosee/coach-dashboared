-- Run after the agreement privilege migration on a disposable database.
-- All fixtures roll back.
BEGIN;

DO $$
DECLARE
  coach_a uuid := gen_random_uuid();
  coach_b uuid := gen_random_uuid();
  competitor_a uuid := gen_random_uuid();
  competitor_b uuid := gen_random_uuid();
  agreement_a uuid := gen_random_uuid();
  agreement_b uuid := gen_random_uuid();
  service_agreement uuid := gen_random_uuid();
  api_role name;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon'::name, 'authenticated'::name] LOOP
    IF pg_catalog.has_any_column_privilege(api_role, 'public.agreements', 'INSERT')
      OR pg_catalog.has_any_column_privilege(api_role, 'public.agreements', 'UPDATE')
      OR pg_catalog.has_table_privilege(api_role, 'public.agreements', 'DELETE')
      OR pg_catalog.has_table_privilege(api_role, 'public.agreements', 'TRUNCATE')
    THEN
      RAISE EXCEPTION 'Agreement privileges are not read-only for %', api_role;
    END IF;
  END LOOP;

  INSERT INTO auth.users (id) VALUES (coach_a), (coach_b);
  INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
  VALUES
    (coach_a, coach_a::text || '@agreements.invalid', 'Fixture A', 'Fixture', 'A', 'Fixture School'),
    (coach_b, coach_b::text || '@agreements.invalid', 'Fixture B', 'Fixture', 'B', 'Fixture School');

  INSERT INTO public.competitors (id, coach_id, first_name, last_name)
  VALUES (competitor_a, coach_a, 'Fixture', 'A'), (competitor_b, coach_b, 'Fixture', 'B');

  INSERT INTO public.agreements (id, competitor_id, request_id, signed_pdf_path)
  VALUES
    (agreement_a, competitor_a, agreement_a::text, 'fixtures/agreement-a.pdf'),
    (agreement_b, competitor_b, agreement_b::text, 'fixtures/agreement-b.pdf');

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', coach_a)::text,
    true
  );

  IF NOT EXISTS (SELECT 1 FROM public.agreements WHERE id = agreement_a)
    OR EXISTS (SELECT 1 FROM public.agreements WHERE id = agreement_b)
  THEN
    RAISE EXCEPTION 'Agreement reads did not preserve coach RLS';
  END IF;

  BEGIN
    UPDATE public.agreements SET signed_pdf_path = 'fixtures/changed.pdf' WHERE id = agreement_a;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for an authenticated agreement update';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.agreements (competitor_id, request_id)
    VALUES (competitor_a, 'fixtures/rejected-insert');
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for an authenticated agreement insert';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    DELETE FROM public.agreements WHERE id = agreement_a;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for an authenticated agreement delete';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  RESET ROLE;
  SET LOCAL ROLE service_role;
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"service_role"}', true);

  INSERT INTO public.agreements (id, competitor_id, request_id)
  VALUES (service_agreement, competitor_a, service_agreement::text);

  UPDATE public.agreements
  SET signed_pdf_path = 'fixtures/service-agreement.pdf'
  WHERE id = service_agreement;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expected the service role to update the agreement';
  END IF;

  DELETE FROM public.agreements WHERE id = service_agreement;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expected the service role to delete the agreement';
  END IF;

  RESET ROLE;
END $$;

ROLLBACK;
