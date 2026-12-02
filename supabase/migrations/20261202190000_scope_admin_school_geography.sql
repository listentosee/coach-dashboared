-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 83ca988c9ee21c050ff8eb6a21e6d0efa5e68f0392076d8ea9a52bab817841e3
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class profile JOIN pg_attribute geo ON geo.attrelid = profile.oid
    WHERE profile.oid = to_regclass('public.profiles')
      AND profile.relowner = 'postgres'::regrole AND profile.relrowsecurity
      AND geo.attname = 'school_geo' AND geo.atttypid = 'jsonb'::regtype
      AND geo.attnum > 0 AND NOT geo.attisdropped AND geo.attgenerated = ''
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'admin_set_coach_school_geo'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.admin_set_coach_school_geo(uuid, uuid, jsonb)')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3g scoped school geography write')
  ) THEN
    RAISE EXCEPTION 'Scoped school geography migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_set_coach_school_geo(p_actor uuid, p_coach uuid, p_school_geo jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $set_school_geo$
DECLARE
  fields constant text[] := ARRAY['lat', 'lon', 'street_address', 'city', 'state', 'county', 'zip'];
  result jsonb;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'School geography admin scope denied';
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'School geography admin scope denied';
  END IF;

  IF p_coach IS NULL OR jsonb_typeof(p_school_geo) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid school geography';
  END IF;
  IF NOT (p_school_geo ?& fields) OR p_school_geo - fields <> '{}'::jsonb OR EXISTS (
    SELECT FROM jsonb_each(p_school_geo) AS field
    WHERE jsonb_typeof(field.value) NOT IN ('null',
      CASE WHEN field.key IN ('lat', 'lon') THEN 'number' ELSE 'string' END)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid school geography';
  END IF;

  UPDATE public.profiles AS coach SET school_geo = p_school_geo
  WHERE coach.id = p_coach AND coach.role = 'coach'
  RETURNING jsonb_build_object('id', coach.id, 'school_geo', coach.school_geo) INTO result;
  RETURN result;
END;
$set_school_geo$;

REVOKE ALL ON FUNCTION public.admin_set_coach_school_geo(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_set_coach_school_geo(uuid, uuid, jsonb) TO coach_admin;
COMMENT ON FUNCTION public.admin_set_coach_school_geo(uuid, uuid, jsonb) IS 'coach-dashboard B3g scoped school geography write';

DO $acl$
DECLARE
  routine regprocedure := 'public.admin_set_coach_school_geo(uuid, uuid, jsonb)'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  admin_role oid := 'coach_admin'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, admin_role)
      OR (acl.grantee = admin_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped school geography direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = admin_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped school geography effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
