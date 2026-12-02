-- Read-only catalog checks by default. Behavior uses synthetic rows in a marked
-- disposable database and rolls back all writes.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.admin_seed_nice_work_roles(uuid,jsonb)'::regprocedure;
  work_roles regclass := 'public.nice_framework_work_roles'::regclass;
  subject name;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'integer'::regtype
      AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'admin_seed_nice_work_roles') <> 1 THEN
    RAISE EXCEPTION 'NICE seed routine identity differs';
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_admin'::regrole)
      OR (acl.grantee = 'coach_admin'::regrole AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'NICE seed routine direct ACL differs';
  END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
  LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_admin')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'NICE seed routine effective ACL differs';
    END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, work_roles, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, work_roles, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN
      RAISE EXCEPTION 'A workload role can access the NICE reference table directly';
    END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3h_local_fixture}
\if :b3h_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  admin_id constant uuid := 'b3a00000-0000-4000-8000-000000000041';
  coach_id constant uuid := 'b3a00000-0000-4000-8000-000000000042';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3h NICE seed assertion fixture'
  THEN
    RAISE EXCEPTION 'NICE seed behavior requires a marked disposable database';
  END IF;

  INSERT INTO auth.users (id) VALUES (admin_id), (coach_id);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name)
  VALUES (admin_id,admin_id || '@test.invalid','admin','Fixture Admin','Fixture','Admin','Fixture'),
    (coach_id,coach_id || '@test.invalid','coach','Fixture Coach','Fixture','Coach','Fixture');
  INSERT INTO public.nice_framework_work_roles (work_role_id, title, description, category, created_at)
  VALUES ('DD-WRL-FIXTURE-OLD','Old title','Old description','DD','2000-01-01'),
    ('OG-WRL-FIXTURE-UNRELATED','Unrelated reference','Unrelated text','OG','2001-01-01');

  PERFORM set_config('coach_b3h.admin', admin_id::text, true);
  PERFORM set_config('coach_b3h.coach', coach_id::text, true);
END;
$fixture$;

SET LOCAL ROLE coach_admin;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.admin_seed_nice_work_roles(current_setting('coach_b3h.admin')::uuid, '[]');
    RAISE EXCEPTION 'A non-gateway session reached the NICE seed';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'NICE seed admin scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_admin;
DO $gateway$
DECLARE
  admin_id constant uuid := current_setting('coach_b3h.admin')::uuid;
  coach_id constant uuid := current_setting('coach_b3h.coach')::uuid;
  existing constant jsonb := '{"work_role_id":"DD-WRL-FIXTURE-OLD","title":"New title","description":null,"category":"DD"}';
  added constant jsonb := '{"work_role_id":"S-WRL-FIXTURE-NEW","title":"New reference","description":"","category":"S"}';
  duplicate constant jsonb := '{"work_role_id":"IN-WRL-FIXTURE-DUP","title":"Duplicate","description":"","category":"IN"}';
  batch constant jsonb := jsonb_build_array(existing, added);
  invalid jsonb;
BEGIN
  IF public.admin_seed_nice_work_roles(admin_id, batch) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'NICE seed first batch returned the wrong affected count';
  END IF;
  IF public.admin_seed_nice_work_roles(admin_id, batch) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'NICE seed repeated batch returned the wrong affected count';
  END IF;

  BEGIN
    PERFORM public.admin_seed_nice_work_roles(coach_id, batch);
    RAISE EXCEPTION 'A non-admin actor seeded NICE roles';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'NICE seed admin scope denied' THEN RAISE; END IF;
  END;

  FOREACH invalid IN ARRAY ARRAY[NULL::jsonb, '{}'::jsonb, '[]'::jsonb, '[false]'::jsonb,
    jsonb_build_array(added - 'description'), jsonb_build_array(added || '{"category":"DD"}'::jsonb),
    jsonb_build_array(added || '{"created_at":"1990-01-01"}'::jsonb),
    jsonb_build_array(added || '{"title":2}'::jsonb)]
  LOOP
    BEGIN
      PERFORM public.admin_seed_nice_work_roles(admin_id, invalid);
      RAISE EXCEPTION 'A malformed NICE upsert was accepted';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM IS DISTINCT FROM 'Invalid NICE work roles' THEN RAISE; END IF;
    END;
  END LOOP;

  BEGIN
    PERFORM public.admin_seed_nice_work_roles(admin_id, jsonb_build_array(duplicate, duplicate));
    RAISE EXCEPTION 'Duplicate IDs reached a successful NICE upsert';
  EXCEPTION WHEN cardinality_violation THEN
    NULL;
  END;
END;
$gateway$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $verify$
BEGIN
  IF NOT EXISTS (SELECT FROM public.nice_framework_work_roles WHERE work_role_id = 'DD-WRL-FIXTURE-OLD'
      AND title = 'New title' AND description IS NULL AND category = 'DD' AND created_at = '2000-01-01')
    OR NOT EXISTS (SELECT FROM public.nice_framework_work_roles WHERE work_role_id = 'S-WRL-FIXTURE-NEW'
      AND title = 'New reference' AND description = '' AND category = 'S' AND created_at IS NOT NULL)
    OR NOT EXISTS (SELECT FROM public.nice_framework_work_roles WHERE work_role_id = 'OG-WRL-FIXTURE-UNRELATED'
      AND title = 'Unrelated reference' AND description = 'Unrelated text' AND created_at = '2001-01-01')
    OR EXISTS (SELECT FROM public.nice_framework_work_roles WHERE work_role_id = 'IN-WRL-FIXTURE-DUP')
  THEN
    RAISE EXCEPTION 'NICE seed affected an unexpected row or column, or partially applied a failed batch';
  END IF;
END;
$verify$;
ROLLBACK;
\endif
\endif
