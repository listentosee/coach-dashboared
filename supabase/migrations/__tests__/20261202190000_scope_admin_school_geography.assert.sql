-- The default catalog assertion is read-only. The behavioral assertions require
-- a marked disposable database and roll back all synthetic fixtures.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.admin_set_coach_school_geo(uuid,uuid,jsonb)'::regprocedure;
  profiles regclass := 'public.profiles'::regclass;
  subject name;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'jsonb'::regtype
      AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'admin_set_coach_school_geo') <> 1 THEN
    RAISE EXCEPTION 'School geography routine identity differs';
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_admin'::regrole)
      OR (acl.grantee = 'coach_admin'::regrole AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'School geography routine direct ACL differs';
  END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
  LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_admin')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'School geography routine effective ACL differs';
    END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, profiles, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, profiles, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN
      RAISE EXCEPTION 'A workload can access profiles directly';
    END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3g_local_fixture}
\if :b3g_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  admin_id constant uuid := 'b3a00000-0000-4000-8000-000000000031';
  coach_id constant uuid := 'b3a00000-0000-4000-8000-000000000032';
  other_id constant uuid := 'b3a00000-0000-4000-8000-000000000033';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3g school geography assertion fixture'
  THEN
    RAISE EXCEPTION 'School geography behavior requires a marked disposable database';
  END IF;

  INSERT INTO auth.users (id) VALUES (admin_id), (coach_id), (other_id);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name,school_geo,updated_at)
  VALUES
    (admin_id,admin_id || '@test.invalid','admin','Fixture Admin','Fixture','Admin','Fixture',NULL,'2000-01-01'),
    (coach_id,coach_id || '@test.invalid','coach','Fixture Coach','Fixture','Coach','Fixture',NULL,'2000-01-01'),
    (other_id,other_id || '@test.invalid','coach','Fixture Other','Fixture','Other','Fixture','{"city":"Other"}','2000-01-01');

  PERFORM set_config('coach_b3g.admin', admin_id::text, true);
  PERFORM set_config('coach_b3g.coach', coach_id::text, true);
  PERFORM set_config('coach_b3g.other', other_id::text, true);
  PERFORM set_config('coach_b3g.clear',
    '{"lat":null,"lon":null,"street_address":null,"city":null,"state":null,"county":null,"zip":null}', true);
END;
$fixture$;

SET LOCAL ROLE coach_admin;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.admin_set_coach_school_geo(current_setting('coach_b3g.admin')::uuid,
      current_setting('coach_b3g.coach')::uuid, current_setting('coach_b3g.clear')::jsonb);
    RAISE EXCEPTION 'A non-gateway session reached the School Geo write';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'School geography admin scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_admin;
DO $gateway$
DECLARE
  admin_id constant uuid := current_setting('coach_b3g.admin')::uuid;
  coach_id constant uuid := current_setting('coach_b3g.coach')::uuid;
  other_id constant uuid := current_setting('coach_b3g.other')::uuid;
  empty_geo constant jsonb := current_setting('coach_b3g.clear')::jsonb;
  updated_geo constant jsonb := empty_geo || '{"lat":32.25,"city":"Fixture City"}'::jsonb;
  result jsonb;
  invalid jsonb;
BEGIN
  result := public.admin_set_coach_school_geo(admin_id, coach_id, updated_geo);
  IF result IS DISTINCT FROM jsonb_build_object('id', coach_id, 'school_geo', updated_geo) THEN
    RAISE EXCEPTION 'School geography update returned the wrong receipt';
  END IF;

  IF public.admin_set_coach_school_geo(admin_id, admin_id, empty_geo) IS NOT NULL
    OR public.admin_set_coach_school_geo(admin_id, 'b3a00000-0000-4000-8000-000000000099', empty_geo) IS NOT NULL
  THEN
    RAISE EXCEPTION 'School geography update accepted a non-coach target';
  END IF;

  BEGIN
    PERFORM public.admin_set_coach_school_geo(coach_id, other_id, updated_geo);
    RAISE EXCEPTION 'A non-admin actor wrote school geography';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'School geography admin scope denied' THEN RAISE; END IF;
  END;

  FOREACH invalid IN ARRAY ARRAY[NULL::jsonb, '[]'::jsonb, empty_geo - 'zip',
    empty_geo || '{"role":"admin"}'::jsonb, empty_geo || '{"lat":"32"}'::jsonb,
    empty_geo || '{"city":32}'::jsonb]
  LOOP
    BEGIN
      PERFORM public.admin_set_coach_school_geo(admin_id, other_id, invalid);
      RAISE EXCEPTION 'A malformed School Geo payload was accepted';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM IS DISTINCT FROM 'Invalid school geography' THEN RAISE; END IF;
    END;
  END LOOP;

  result := public.admin_set_coach_school_geo(admin_id, coach_id, empty_geo);
  IF result IS DISTINCT FROM jsonb_build_object('id', coach_id, 'school_geo', empty_geo) THEN
    RAISE EXCEPTION 'Clearing School Geo returned the wrong receipt';
  END IF;
END;
$gateway$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $verify$
BEGIN
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = current_setting('coach_b3g.coach')::uuid
      AND school_geo = current_setting('coach_b3g.clear')::jsonb AND role = 'coach'
      AND email = id::text || '@test.invalid' AND updated_at > '2000-01-01')
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = current_setting('coach_b3g.admin')::uuid
      AND school_geo IS NULL AND role = 'admin')
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = current_setting('coach_b3g.other')::uuid
      AND school_geo = '{"city":"Other"}'::jsonb AND role = 'coach')
  THEN
    RAISE EXCEPTION 'The school geography write affected an unexpected profile field or row';
  END IF;
END;
$verify$;
ROLLBACK;
\endif
\endif
