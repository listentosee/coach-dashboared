-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: c02832d7150ceb9b61d65301e617f823fc047616f74d31b0dc27beb55805ab42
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
      AND to_regprocedure('public.derive_competitor_status(public.competitors)') IS NOT NULL
      AND to_regprocedure('public.job_queue_enqueue(text,jsonb,timestamptz,integer)') IS NOT NULL
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (
            ('coach_id', 'uuid'::regtype), ('status', 'text'::regtype),
            ('grade', 'text'::regtype), ('gender', 'text'::regtype), ('race', 'text'::regtype),
            ('ethnicity', 'text'::regtype), ('years_competing', 'integer'::regtype),
            ('level_of_technology', 'text'::regtype), ('email_personal', 'text'::regtype), ('email_school', 'text'::regtype),
            ('parent_name', 'text'::regtype), ('parent_email', 'text'::regtype), ('parent_email_is_valid', 'boolean'::regtype),
            ('parent_email_validated_at', 'timestamptz'::regtype), ('parent_email_invalid_reason', 'text'::regtype),
            ('updated_at', 'timestamptz'::regtype))) = 16
      AND EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = to_regclass('public.profiles')
        AND a.attname = 'email' AND a.atttypid = 'text'::regtype AND NOT a.attisdropped)
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'save_competitor_profile_from_link'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.save_competitor_profile_from_link(text, jsonb, text, boolean)')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3q scoped profile link save')
  ) THEN
    RAISE EXCEPTION 'Scoped profile link save migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.save_competitor_profile_from_link(
  p_token text, p_changes jsonb, p_observed_parent_email text, p_parent_verified boolean
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $save_competitor_profile_from_link$
DECLARE
  competitor public.competitors;
  previous_status text;
  old_parent_email text;
  new_parent_email text;
  normalized_personal_email text;
  years numeric;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile link save scope denied'; END IF;

  IF p_token IS NULL OR pg_catalog.length(p_token) <> 64
    OR p_token COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN 'link_invalid'; END IF;

  SELECT c.* INTO competitor
  FROM public.competitors c
  WHERE c.profile_update_token = p_token
    AND c.profile_update_token_expires > pg_catalog.statement_timestamp()
  FOR UPDATE;
  IF NOT FOUND OR competitor.profile_update_token_expires <= pg_catalog.clock_timestamp()
  THEN RETURN 'link_invalid'; END IF;

  IF pg_catalog.jsonb_typeof(p_changes) IS DISTINCT FROM 'object' OR p_parent_verified IS NULL
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile details'; END IF;
  IF NOT (p_changes ?& ARRAY['grade','gender','race','ethnicity','years_competing',
      'level_of_technology','email_personal','parent_name','parent_email'])
    OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_changes)) <> 9
    OR pg_catalog.jsonb_typeof(p_changes->'years_competing') IS DISTINCT FROM 'number'
    OR EXISTS (
      SELECT FROM unnest(ARRAY['grade','gender','race','ethnicity','level_of_technology']) field(name)
      WHERE pg_catalog.jsonb_typeof(p_changes->field.name) IS DISTINCT FROM 'string'
        OR pg_catalog.length(p_changes->>field.name) > 128
        OR (p_changes->>field.name) COLLATE pg_catalog."C" !~ '[^[:space:]]'
    ) OR EXISTS (
      SELECT FROM unnest(ARRAY['email_personal','parent_email']) field(name)
      WHERE pg_catalog.jsonb_typeof(p_changes->field.name) NOT IN ('string','null')
        OR pg_catalog.length(p_changes->>field.name) > 254
        OR (p_changes->>field.name) COLLATE pg_catalog."C" !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    ) OR pg_catalog.jsonb_typeof(p_changes->'parent_name') NOT IN ('string','null')
    OR pg_catalog.length(p_changes->>'parent_name') > 200
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile details'; END IF;

  years := (p_changes->>'years_competing')::numeric;
  IF years <> pg_catalog.trunc(years) OR years < 0 OR years > 20
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile details'; END IF;

  old_parent_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(competitor.parent_email)), '');
  new_parent_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_changes->>'parent_email')), '');
  IF old_parent_email IS DISTINCT FROM NULLIF(pg_catalog.lower(pg_catalog.btrim(p_observed_parent_email)), '')
  THEN RETURN 'profile_changed'; END IF;

  normalized_personal_email := pg_catalog.lower(pg_catalog.btrim(p_changes->>'email_personal'));
  IF normalized_personal_email IS NOT NULL AND (
    EXISTS (SELECT FROM public.profiles profile
      WHERE pg_catalog.lower(pg_catalog.btrim(profile.email)) = normalized_personal_email)
    OR EXISTS (SELECT FROM public.competitors other
      WHERE other.id <> competitor.id
        AND (pg_catalog.lower(pg_catalog.btrim(other.email_school)) = normalized_personal_email
          OR pg_catalog.lower(pg_catalog.btrim(other.email_personal)) = normalized_personal_email))
  ) THEN RETURN 'email_conflict'; END IF;

  previous_status := competitor.status;
  competitor.grade := p_changes->>'grade';
  competitor.gender := p_changes->>'gender';
  competitor.race := p_changes->>'race';
  competitor.ethnicity := p_changes->>'ethnicity';
  competitor.years_competing := years::integer;
  competitor.level_of_technology := p_changes->>'level_of_technology';
  competitor.email_personal := p_changes->>'email_personal';
  competitor.parent_name := NULLIF(p_changes->>'parent_name', '');
  competitor.parent_email := new_parent_email;
  IF old_parent_email IS DISTINCT FROM new_parent_email THEN
    competitor.parent_email_is_valid := CASE WHEN p_parent_verified AND new_parent_email IS NOT NULL THEN true END;
    competitor.parent_email_validated_at := CASE WHEN competitor.parent_email_is_valid IS TRUE
      THEN pg_catalog.statement_timestamp() END;
    competitor.parent_email_invalid_reason := NULL;
  END IF;
  competitor.status := public.derive_competitor_status(competitor);

  UPDATE public.competitors c
  SET grade = competitor.grade, gender = competitor.gender, race = competitor.race,
    ethnicity = competitor.ethnicity, years_competing = competitor.years_competing,
    level_of_technology = competitor.level_of_technology, email_personal = competitor.email_personal,
    parent_name = competitor.parent_name, parent_email = competitor.parent_email,
    parent_email_is_valid = competitor.parent_email_is_valid,
    parent_email_validated_at = competitor.parent_email_validated_at,
    parent_email_invalid_reason = competitor.parent_email_invalid_reason,
    status = competitor.status, profile_update_token = NULL, profile_update_token_expires = NULL,
    updated_at = pg_catalog.statement_timestamp()
  WHERE c.id = competitor.id AND c.profile_update_token = p_token;
  IF NOT FOUND THEN RETURN 'link_invalid'; END IF;

  IF competitor.status = 'profile' AND previous_status IS DISTINCT FROM 'profile' THEN
    IF (public.job_queue_enqueue(
      'game_platform_onboard_competitors',
      pg_catalog.jsonb_build_object('competitorIds', ARRAY[competitor.id], 'coachId', competitor.coach_id,
        'onlyActive', false, 'source', 'profile_update'),
      pg_catalog.statement_timestamp(), 5
    )).id IS NULL
    THEN RAISE EXCEPTION 'Profile onboarding queue did not admit the saved row'; END IF;
  END IF;

  RETURN 'updated';
END;
$save_competitor_profile_from_link$;

REVOKE ALL ON FUNCTION public.save_competitor_profile_from_link(text, jsonb, text, boolean)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.save_competitor_profile_from_link(text, jsonb, text, boolean) TO coach_app;
COMMENT ON FUNCTION public.save_competitor_profile_from_link(text, jsonb, text, boolean) IS 'coach-dashboard B3q scoped profile link save';

DO $acl$
DECLARE
  routine regprocedure := 'public.save_competitor_profile_from_link(text, jsonb, text, boolean)'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  app_role oid := 'coach_app'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, app_role)
      OR (acl.grantee = app_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped profile link save direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = app_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped profile link save effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
