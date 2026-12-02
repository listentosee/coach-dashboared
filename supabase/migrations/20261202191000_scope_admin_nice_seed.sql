-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 10c02525ec0df902f856c85ca68f948277ef4c25f5628825cc363140d836d0ac
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class roles
    WHERE roles.oid = to_regclass('public.nice_framework_work_roles')
      AND roles.relowner = 'postgres'::regrole AND roles.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = roles.oid AND a.atttypid = 'text'::regtype
          AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
          AND a.attname IN ('work_role_id', 'title', 'description', 'category')) = 4
      AND EXISTS (
        SELECT FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid
        WHERE k.conrelid = roles.oid AND k.contype = 'p'
          AND a.attname = 'work_role_id' AND k.conkey = ARRAY[a.attnum]
      )
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'admin_seed_nice_work_roles'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.admin_seed_nice_work_roles(uuid, jsonb)')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3h scoped NICE seed')
  ) THEN
    RAISE EXCEPTION 'Scoped NICE seed migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_seed_nice_work_roles(p_actor uuid, p_roles jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $seed_nice_roles$
DECLARE
  fields constant text[] := ARRAY['work_role_id', 'title', 'description', 'category'];
  affected integer;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'NICE seed admin scope denied';
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'NICE seed admin scope denied';
  END IF;

  IF jsonb_typeof(p_roles) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid NICE work roles';
  END IF;
  IF jsonb_array_length(p_roles) = 0 OR EXISTS (
    SELECT FROM jsonb_array_elements(p_roles) AS item(value)
    WHERE CASE WHEN jsonb_typeof(item.value) IS DISTINCT FROM 'object' THEN true ELSE
      NOT (item.value ?& fields) OR item.value - fields <> '{}'::jsonb
      OR jsonb_typeof(item.value -> 'work_role_id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item.value -> 'title') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item.value -> 'description') NOT IN ('null', 'string')
      OR jsonb_typeof(item.value -> 'category') IS DISTINCT FROM 'string'
      OR strpos(item.value ->> 'work_role_id', '-WRL-') = 0
      OR item.value ->> 'category' IS DISTINCT FROM split_part(item.value ->> 'work_role_id', '-', 1)
    END
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid NICE work roles';
  END IF;

  INSERT INTO public.nice_framework_work_roles (work_role_id, title, description, category)
  SELECT input.work_role_id, input.title, input.description, input.category
  FROM jsonb_to_recordset(p_roles) AS input(work_role_id text, title text, description text, category text)
  ON CONFLICT (work_role_id) DO UPDATE
  SET title = EXCLUDED.title, description = EXCLUDED.description, category = EXCLUDED.category;

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$seed_nice_roles$;

REVOKE ALL ON FUNCTION public.admin_seed_nice_work_roles(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_seed_nice_work_roles(uuid, jsonb) TO coach_admin;
COMMENT ON FUNCTION public.admin_seed_nice_work_roles(uuid, jsonb) IS 'coach-dashboard B3h scoped NICE seed';

DO $acl$
DECLARE
  routine regprocedure := 'public.admin_seed_nice_work_roles(uuid, jsonb)'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  admin_role oid := 'coach_admin'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, admin_role)
      OR (acl.grantee = admin_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped NICE seed direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = admin_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped NICE seed effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
