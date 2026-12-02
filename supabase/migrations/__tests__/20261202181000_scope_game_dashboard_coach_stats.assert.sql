-- Read-only catalog checks by default. Behavior requires a marked disposable
-- database and its local superuser. All synthetic rows roll back.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  target oid := 'public.game_dashboard_private_rows(uuid,uuid,uuid[],text[])'::regprocedure;
  subject name;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = target AND p.proowner = 'postgres'::regrole
      AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""']
      AND p.prorettype = 'jsonb'::regtype AND NOT p.proretset
      AND obj_description(p.oid, 'pg_proc') = 'coach-dashboard B3b scoped dashboard projection'
  ) THEN
    RAISE EXCEPTION 'Dashboard routine privileges or identity changed';
  END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
  LOOP
    IF has_function_privilege(subject, target, 'EXECUTE') IS DISTINCT FROM (subject IN ('coach_app','coach_admin'))
      OR has_function_privilege(subject, target, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Dashboard effective routine ACL changed';
    END IF;
  END LOOP;

  -- Browser and legacy raw ACLs are intentionally preserved. Compare them
  -- against the site's pre-migration catalog rather than assuming absence.
  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, 'public.game_platform_stats', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'public.game_platform_stats', 'DELETE,TRUNCATE,TRIGGER')
    THEN
      RAISE EXCEPTION 'A scoped role can access the stats table directly';
    END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3d_local_fixture}
\if :b3d_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;
SET LOCAL timezone = 'UTC';

DO $fixture$
DECLARE
  coach_a uuid := 'b3d00000-0000-4000-8000-000000000001';
  coach_b uuid := 'b3d00000-0000-4000-8000-000000000002';
  admin uuid := 'b3d00000-0000-4000-8000-000000000003';
  student_a uuid := 'b3d00000-0000-4000-8000-000000000011';
  student_b uuid := 'b3d00000-0000-4000-8000-000000000012';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3d dashboard stats assertion fixture'
  THEN
    RAISE EXCEPTION 'Dashboard stats behavior assertions require a marked disposable database';
  END IF;

  INSERT INTO auth.users(id) VALUES (coach_a), (coach_b), (admin);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
  VALUES (coach_a,coach_a || '@test.invalid','coach','Fixture A','Fixture','A','Fixture'),
    (coach_b,coach_b || '@test.invalid','coach','Fixture B','Fixture','B','Fixture'),
    (admin,admin || '@test.invalid','admin','Fixture Admin','Fixture','Admin','Fixture');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name,game_platform_id)
  VALUES (student_a,coach_a,'Fixture','First',NULL), (student_b,coach_b,'Fixture','Second',NULL);
  INSERT INTO public.game_platform_stats(competitor_id,challenges_completed,monthly_ctf_challenges,last_activity,total_score)
  VALUES (student_a,9,4,'2026-02-20T10:00:00Z',900), (student_b,7,3,NULL,700);
  PERFORM set_config('coach_b3d.coach_a', coach_a::text, true);
  PERFORM set_config('coach_b3d.coach_b', coach_b::text, true);
  PERFORM set_config('coach_b3d.admin', admin::text, true);
  PERFORM set_config('coach_b3d.student_a', student_a::text, true);
  PERFORM set_config('coach_b3d.student_b', student_b::text, true);
END;
$fixture$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $coach$
DECLARE
  coach_id uuid := current_setting('coach_b3d.coach_a')::uuid;
  student_a uuid := current_setting('coach_b3d.student_a')::uuid;
  student_b uuid := current_setting('coach_b3d.student_b')::uuid;
  stats jsonb;
BEGIN
  stats := public.game_dashboard_private_rows(coach_id, coach_id, ARRAY[student_a,student_b], '{}') -> 'stats';
  IF stats IS DISTINCT FROM jsonb_build_array(jsonb_build_object(
    'competitor_id', student_a, 'challenges_completed', 9, 'monthly_ctf_challenges', 4,
    'last_activity', '2026-02-20T10:00:00Z'::timestamptz
  )) THEN
    RAISE EXCEPTION 'Coach stats did not project only its verified roster and four allowed fields';
  END IF;

  stats := public.game_dashboard_private_rows(coach_id, NULL, ARRAY[student_b], '{}') -> 'stats';
  IF stats IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'A foreign competitor appeared in coach stats'; END IF;
  stats := public.game_dashboard_private_rows(coach_id, NULL, '{}', '{}') -> 'stats';
  IF stats IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'An empty roster returned stats'; END IF;
  BEGIN
    PERFORM public.game_dashboard_private_rows(coach_id,
      current_setting('coach_b3d.coach_b')::uuid, ARRAY[student_b], '{}');
    RAISE EXCEPTION 'Coach could switch to a different roster';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM total_score FROM public.game_platform_stats;
    RAISE EXCEPTION 'Coach workload read the raw stats table';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$coach$;

SET LOCAL ROLE coach_admin;
DO $admin$
DECLARE
  actor uuid := current_setting('coach_b3d.admin')::uuid;
  coach_b uuid := current_setting('coach_b3d.coach_b')::uuid;
  student_a uuid := current_setting('coach_b3d.student_a')::uuid;
  student_b uuid := current_setting('coach_b3d.student_b')::uuid;
  stats jsonb;
BEGIN
  stats := public.game_dashboard_private_rows(actor, NULL, ARRAY[student_a,student_b], '{}') -> 'stats';
  IF jsonb_array_length(stats) <> 2 OR stats -> 0 ->> 'competitor_id' IS DISTINCT FROM student_a::text
    OR stats -> 1 ->> 'competitor_id' IS DISTINCT FROM student_b::text
    OR stats::text LIKE '%total_score%'
  THEN
    RAISE EXCEPTION 'Admin global dashboard stats changed';
  END IF;
  stats := public.game_dashboard_private_rows(actor, coach_b, ARRAY[student_a,student_b], '{}') -> 'stats';
  IF stats IS DISTINCT FROM jsonb_build_array(jsonb_build_object(
    'competitor_id', student_b, 'challenges_completed', 7, 'monthly_ctf_challenges', 3, 'last_activity', NULL
  )) THEN
    RAISE EXCEPTION 'Admin selected-coach stats changed';
  END IF;
END;
$admin$;

SET LOCAL ROLE authenticated;
DO $browser$
DECLARE actor uuid := current_setting('coach_b3d.coach_a')::uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',actor)::text, true);
  BEGIN
    PERFORM public.game_dashboard_private_rows(actor, actor, '{}', '{}');
    RAISE EXCEPTION 'Plain authenticated session invoked the workload RPC';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$browser$;

SET LOCAL ROLE service_role;
DO $legacy$
BEGIN
  BEGIN
    PERFORM public.game_dashboard_private_rows(current_setting('coach_b3d.admin')::uuid, NULL, '{}', '{}');
    RAISE EXCEPTION 'Legacy service role invoked the workload RPC';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$legacy$;
ROLLBACK;
\endif
\endif
