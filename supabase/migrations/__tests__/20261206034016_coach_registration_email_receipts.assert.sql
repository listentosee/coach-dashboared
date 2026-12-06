-- Test only on a disposable database. The fixtures and replay-only grant roll back.
BEGIN;

DO $assert$
BEGIN
  IF NOT pg_catalog.has_table_privilege('coach_app', 'public.activity_logs', 'SELECT')
     OR NOT pg_catalog.has_table_privilege('coach_app', 'public.activity_logs', 'INSERT')
     OR pg_catalog.has_table_privilege('coach_app', 'public.activity_logs', 'UPDATE,DELETE,TRUNCATE')
     OR pg_catalog.has_table_privilege('anon', 'public.activity_logs', 'SELECT,INSERT') THEN
    RAISE EXCEPTION 'Unexpected registration email receipt privileges';
  END IF;
END;
$assert$;

-- The signed-in production role can insert its own activity rows. A historical
-- replay may lack its table grant, so exercise the reviewed policies either way.
GRANT INSERT ON TABLE public.activity_logs TO authenticated;

DO $assert$
DECLARE
  coach_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id) VALUES (coach_id);
  INSERT INTO public.profiles (id, email, role, full_name, first_name, last_name, school_name)
  VALUES (coach_id, coach_id::text || '@example.invalid', 'coach', 'Fixture Coach', 'Fixture', 'Coach', 'Fixture School')
  ON CONFLICT (id) DO NOTHING;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', coach_id)::text, true);

  INSERT INTO public.activity_logs (user_id, action)
  VALUES (coach_id, 'fixture_regular_activity');

  BEGIN
    INSERT INTO public.activity_logs (user_id, action, metadata)
    VALUES (coach_id, 'coach_registration_email_sent', '{"kind":"summary"}');
    RAISE EXCEPTION 'Authenticated coach wrote a reserved email receipt';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RESET ROLE;

  SET LOCAL ROLE coach_app;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_app"}', true);
  INSERT INTO public.activity_logs (user_id, action, metadata)
  VALUES (coach_id, 'coach_registration_email_sent', '{"kind":"summary"}');

  IF (SELECT count(*) FROM public.activity_logs
      WHERE user_id = coach_id AND action = 'coach_registration_email_sent'
        AND metadata->>'kind' = 'summary') <> 1 THEN
    RAISE EXCEPTION 'Workload could not read the verified coach email receipt';
  END IF;
  IF EXISTS (SELECT FROM public.activity_logs
      WHERE user_id = coach_id AND action = 'fixture_regular_activity') THEN
    RAISE EXCEPTION 'Workload could read an unrelated activity row';
  END IF;
  RESET ROLE;
END;
$assert$;

ROLLBACK;
