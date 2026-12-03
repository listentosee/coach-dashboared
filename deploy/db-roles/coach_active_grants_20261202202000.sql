-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 39c7c12ba62d06706c6f20800484a9fdeec4965712a6ff1bcac44c9b97a856e5
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class competitors
    WHERE competitors.oid = to_regclass('public.competitors')
      AND competitors.relowner = 'postgres'::regrole AND competitors.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype), ('profile_update_token', 'text'::regtype),
            ('profile_update_token_expires', 'timestamptz'::regtype))) = 3
      AND EXISTS (
        SELECT FROM pg_constraint token_key
        JOIN pg_attribute token_column ON token_column.attrelid = competitors.oid
          AND token_column.attname = 'profile_update_token' AND NOT token_column.attisdropped
        JOIN pg_collation token_collation ON token_collation.oid = token_column.attcollation
        WHERE token_key.conrelid = competitors.oid AND token_key.contype = 'u'
          AND token_key.convalidated AND NOT token_key.condeferrable
          AND token_key.conkey = ARRAY[token_column.attnum] AND token_collation.collisdeterministic
      )
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid, a.attnotnull) IN (
            ('first_name', 'text'::regtype, true), ('last_name', 'text'::regtype, true),
            ('grade', 'text'::regtype, false), ('gender', 'text'::regtype, false),
            ('race', 'text'::regtype, false), ('ethnicity', 'text'::regtype, false),
            ('years_competing', 'integer'::regtype, false), ('level_of_technology', 'text'::regtype, false),
            ('is_18_or_over', 'boolean'::regtype, false), ('email_personal', 'text'::regtype, false),
            ('parent_name', 'text'::regtype, false), ('parent_email', 'text'::regtype, false))) = 12
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'read_competitor_profile_for_update'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.read_competitor_profile_for_update(text)')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3p scoped profile form projection')
  ) THEN
    RAISE EXCEPTION 'Scoped profile form read migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.read_competitor_profile_for_update(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $read_competitor_profile_for_update$
DECLARE
  profile jsonb;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile form read scope denied'; END IF;

  IF p_token IS NULL OR pg_catalog.length(p_token) <> 64
    OR p_token COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN NULL; END IF;

  SELECT pg_catalog.jsonb_build_object(
    'first_name', competitor.first_name,
    'last_name', competitor.last_name,
    'grade', competitor.grade,
    'gender', competitor.gender,
    'race', competitor.race,
    'ethnicity', competitor.ethnicity,
    'years_competing', competitor.years_competing,
    'level_of_technology', competitor.level_of_technology,
    'is_18_or_over', competitor.is_18_or_over,
    'email_personal', competitor.email_personal,
    'parent_name', competitor.parent_name,
    'parent_email', competitor.parent_email
  ) INTO profile
  FROM public.competitors competitor
  WHERE competitor.profile_update_token = p_token
    AND competitor.profile_update_token_expires > pg_catalog.statement_timestamp();

  RETURN profile;
END;
$read_competitor_profile_for_update$;

REVOKE ALL ON FUNCTION public.read_competitor_profile_for_update(text)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.read_competitor_profile_for_update(text) TO coach_app;
COMMENT ON FUNCTION public.read_competitor_profile_for_update(text) IS 'coach-dashboard B3p scoped profile form projection';

DO $acl$
DECLARE
  routine regprocedure := 'public.read_competitor_profile_for_update(text)'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  app_role oid := 'coach_app'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, app_role)
      OR (acl.grantee = app_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped profile form read direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = app_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped profile form read effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
