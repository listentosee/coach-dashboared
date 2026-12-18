-- Test only on a disposable database. The fixtures roll back.
BEGIN;

DO $assert$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_policies
      WHERE schemaname = 'public' AND tablename = 'activity_logs'
        AND policyname = 'coach_app_select_student_game_launches'
        AND cmd = 'SELECT' AND roles = '{coach_app}') THEN
    RAISE EXCEPTION 'Missing the launch-record read policy';
  END IF;
  IF pg_catalog.has_table_privilege('anon', 'public.activity_logs', 'SELECT,INSERT') THEN
    RAISE EXCEPTION 'anon reaches activity_logs';
  END IF;
END;
$assert$;

DO $assert$
DECLARE
  student uuid := gen_random_uuid();
  coach uuid := gen_random_uuid();
BEGIN
  SET LOCAL ROLE coach_app;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_app"}', true);
  INSERT INTO public.activity_logs (action, entity_type, entity_id, metadata) VALUES
    ('game_platform_saml_launch', 'competitor', student, '{"role":"coach_student"}'),
    ('game_platform_saml_launch', 'coach_profile', coach, '{"role":"coach_app"}'),
    ('fixture_regular_activity', 'competitor', student, '{}');

  IF (SELECT count(*) FROM public.activity_logs WHERE entity_id = student
      AND action = 'game_platform_saml_launch' AND entity_type = 'competitor') <> 1 THEN
    RAISE EXCEPTION 'Workload could not read a student launch record';
  END IF;
  IF EXISTS (SELECT FROM public.activity_logs WHERE entity_id = coach) THEN
    RAISE EXCEPTION 'Workload could read a coach launch record';
  END IF;
  IF EXISTS (SELECT FROM public.activity_logs WHERE entity_id = student AND action = 'fixture_regular_activity') THEN
    RAISE EXCEPTION 'Workload could read an unrelated activity row';
  END IF;
  RESET ROLE;
END;
$assert$;

ROLLBACK;
