-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 9c24e4872f684b09730ed12213fe4d91d6d1b9ec33eac229b803516153e242d6
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class profiles, pg_class competitors
    WHERE profiles.oid = to_regclass('public.profiles')
      AND competitors.oid = to_regclass('public.competitors')
      AND profiles.relowner = 'postgres'::regrole AND competitors.relowner = 'postgres'::regrole
      AND profiles.relrowsecurity AND competitors.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = profiles.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype),
            ('role', 'public.user_role'::regtype), ('email', 'text'::regtype))) = 3
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype), ('coach_id', 'uuid'::regtype),
            ('email_school', 'text'::regtype), ('email_personal', 'text'::regtype))) = 4
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'email_conflict_indexes'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.email_conflict_indexes(uuid, text[], uuid[], uuid[])')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3l scoped email conflict indexes')
  ) THEN
    RAISE EXCEPTION 'Scoped email conflict migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.email_conflict_indexes(
  p_actor uuid, p_emails text[], p_ignore_profile_ids uuid[], p_ignore_competitor_ids uuid[]
)
RETURNS integer[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $email_conflict_indexes$
DECLARE
  actor_role public.user_role;
  result integer[];
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Email conflict scope denied';
  END IF;

  SELECT profile.role INTO actor_role FROM public.profiles profile WHERE profile.id = p_actor FOR SHARE;
  IF actor_role IS NULL OR actor_role NOT IN ('admin', 'coach') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Email conflict scope denied';
  END IF;

  IF p_emails IS NULL OR cardinality(p_emails) NOT BETWEEN 1 AND 2 OR array_ndims(p_emails) <> 1
    OR p_ignore_profile_ids IS NULL OR cardinality(p_ignore_profile_ids) > 2
    OR COALESCE(array_ndims(p_ignore_profile_ids), 1) <> 1
    OR p_ignore_competitor_ids IS NULL OR cardinality(p_ignore_competitor_ids) > 2
    OR COALESCE(array_ndims(p_ignore_competitor_ids), 1) <> 1
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid email conflict inputs'; END IF;

  IF array_position(p_ignore_profile_ids, NULL) IS NOT NULL
    OR array_position(p_ignore_competitor_ids, NULL) IS NOT NULL
    OR EXISTS (SELECT FROM unnest(p_emails) AS address(value)
      WHERE address.value IS NULL OR btrim(address.value) = '' OR char_length(address.value) > 254)
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid email conflict inputs'; END IF;

  WITH submitted AS (
    SELECT lower(btrim(input.value)) AS email, (input.ordinality - 1)::integer AS position
    FROM unnest(p_emails) WITH ORDINALITY AS input(value, ordinality)
  )
  SELECT COALESCE(array_agg(submitted.position ORDER BY submitted.position), ARRAY[]::integer[]) INTO result
  FROM submitted
  WHERE EXISTS (
    SELECT FROM public.profiles profile
    WHERE lower(btrim(profile.email)) = submitted.email
      AND NOT (profile.id = p_actor AND profile.id = ANY(p_ignore_profile_ids))
  ) OR EXISTS (
    SELECT FROM public.competitors competitor
    WHERE (lower(btrim(competitor.email_school)) = submitted.email
      OR lower(btrim(competitor.email_personal)) = submitted.email)
      AND NOT (competitor.id = ANY(p_ignore_competitor_ids)
        AND (actor_role = 'admin' OR competitor.coach_id = p_actor))
  );
  RETURN result;
END;
$email_conflict_indexes$;

REVOKE ALL ON FUNCTION public.email_conflict_indexes(uuid, text[], uuid[], uuid[])
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.email_conflict_indexes(uuid, text[], uuid[], uuid[]) TO coach_app;
COMMENT ON FUNCTION public.email_conflict_indexes(uuid, text[], uuid[], uuid[]) IS 'coach-dashboard B3l scoped email conflict indexes';

DO $acl$
DECLARE
  routine regprocedure := 'public.email_conflict_indexes(uuid, text[], uuid[], uuid[])'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  app_role oid := 'coach_app'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, app_role)
      OR (acl.grantee = app_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped email conflict direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = app_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped email conflict effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
