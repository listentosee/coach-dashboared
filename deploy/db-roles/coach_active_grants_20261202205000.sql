-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 49defe2e57b45a424dd01a4a1b87e090428c4c838106cc7dc7fb95bafdaf6c0d
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM (VALUES ('job_queue'), ('competitors'), ('profiles'), ('game_platform_profiles'),
      ('game_platform_stats'), ('activity_logs')) AS expected(name)
    LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || expected.name)
    WHERE c.oid IS NULL OR c.relowner <> 'postgres'::regrole OR c.relkind <> 'r'
  ) OR to_regprocedure('public.derive_competitor_status(public.competitors)') IS NULL
    OR to_regtype('public.metactf_role') IS NULL OR to_regtype('public.metactf_sync_status') IS NULL
    OR EXISTS (
      SELECT FROM pg_proc p JOIN (VALUES
      ('read_profile_onboarding_job', 'public.read_profile_onboarding_job(uuid, integer)'),
      ('record_profile_onboarding_coach', 'public.record_profile_onboarding_coach(uuid, integer, integer, text, text)'),
      ('complete_profile_onboarding_job', 'public.complete_profile_onboarding_job(uuid, integer, integer, text, text, text, text)'),
      ('record_profile_onboarding_failure', 'public.record_profile_onboarding_failure(uuid, integer, text)')
      ) expected(name, signature) ON expected.name = p.proname
      WHERE p.pronamespace = 'public'::regnamespace
        AND (p.oid IS DISTINCT FROM to_regprocedure(expected.signature)::oid
          OR p.proowner <> 'postgres'::regrole OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3s claimed profile onboarding')
    )
  THEN RAISE EXCEPTION 'Claimed profile onboarding prerequisites do not match'; END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.read_profile_onboarding_job(p_job_id uuid, p_attempt integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $read_onboarding$
DECLARE
  payload jsonb;
  competitor public.competitors;
  coach public.profiles;
  binding text;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  SELECT job.payload INTO payload
  FROM public.job_queue job
  WHERE job.id = p_job_id AND job.attempts = p_attempt AND job.status = 'running'
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' = 'profile_update'
  FOR SHARE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(payload) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(payload->'competitorIds') IS DISTINCT FROM 'array'
    OR pg_catalog.jsonb_typeof(payload->'coachId') IS DISTINCT FROM 'string'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  IF pg_catalog.jsonb_array_length(payload->'competitorIds') <> 1
    OR pg_catalog.jsonb_typeof(payload->'competitorIds'->0) IS DISTINCT FROM 'string'
    OR NOT pg_catalog.pg_input_is_valid(payload->'competitorIds'->>0, 'uuid')
    OR NOT pg_catalog.pg_input_is_valid(payload->>'coachId', 'uuid')
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  SELECT c.* INTO competitor FROM public.competitors c
  WHERE c.id = (payload->'competitorIds'->>0)::uuid AND c.coach_id = (payload->>'coachId')::uuid
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  SELECT p.* INTO coach FROM public.profiles p WHERE p.id = competitor.coach_id AND p.role = 'coach' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  IF competitor.game_platform_id = competitor.id::text
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'already_synced'); END IF;
  IF competitor.status IS NULL OR competitor.status NOT IN ('profile', 'compliance')
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'requires_profile'); END IF;

  binding := NULLIF(competitor.syned_coach_user_id, '');
  IF binding IS NULL THEN
    SELECT NULLIF(profile.synced_user_id, '') INTO binding
    FROM public.game_platform_profiles profile
    WHERE profile.coach_id = coach.id AND profile.metactf_role = 'coach'
      AND profile.status IN ('approved', 'user_created')
    FOR SHARE;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ready',
    'competitor', pg_catalog.jsonb_build_object(
      'id', competitor.id, 'first_name', competitor.first_name, 'last_name', competitor.last_name,
      'email_school', competitor.email_school, 'email_personal', competitor.email_personal,
      'grade', competitor.grade, 'division', competitor.division,
      'syned_school_id', COALESCE(competitor.syned_school_id, coach.school_name, 'Unknown School'),
      'syned_region_id', COALESCE(competitor.syned_region_id, coach.division::text, 'high_school')),
    'coachBinding', binding,
    'coach', CASE WHEN binding IS NULL THEN pg_catalog.jsonb_build_object(
      'id', coach.id, 'first_name', coach.first_name, 'last_name', coach.last_name,
      'full_name', coach.full_name, 'email', coach.email, 'school_name', coach.school_name,
      'division', coach.division) END
  );
END;
$read_onboarding$;

CREATE OR REPLACE FUNCTION public.record_profile_onboarding_coach(
  p_job_id uuid, p_attempt integer, p_provider_id integer, p_username text, p_status text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $record_coach$
DECLARE
  payload jsonb;
  competitor public.competitors;
  coach public.profiles;
  saved boolean;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  SELECT job.payload INTO payload
  FROM public.job_queue job
  WHERE job.id = p_job_id AND job.attempts = p_attempt AND job.status = 'running'
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' = 'profile_update'
  FOR SHARE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(payload) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(payload->'competitorIds') IS DISTINCT FROM 'array'
    OR pg_catalog.jsonb_typeof(payload->'coachId') IS DISTINCT FROM 'string'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  IF pg_catalog.jsonb_array_length(payload->'competitorIds') <> 1
    OR pg_catalog.jsonb_typeof(payload->'competitorIds'->0) IS DISTINCT FROM 'string'
    OR NOT pg_catalog.pg_input_is_valid(payload->'competitorIds'->>0, 'uuid')
    OR NOT pg_catalog.pg_input_is_valid(payload->>'coachId', 'uuid')
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  SELECT c.* INTO competitor FROM public.competitors c
  WHERE c.id = (payload->'competitorIds'->>0)::uuid AND c.coach_id = (payload->>'coachId')::uuid
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  SELECT p.* INTO coach FROM public.profiles p WHERE p.id = competitor.coach_id AND p.role = 'coach' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  IF p_provider_id IS NULL OR p_provider_id <= 0 OR pg_catalog.length(p_username) > 128
    OR p_status IS NULL OR p_status NOT IN ('pending', 'user_created', 'approved', 'denied', 'error')
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile onboarding provider result'; END IF;

  IF competitor.game_platform_id = competitor.id::text
    OR competitor.status IS NULL OR competitor.status NOT IN ('profile', 'compliance') THEN RETURN false; END IF;
  IF NULLIF(competitor.syned_coach_user_id, '') IS NOT NULL
    AND competitor.syned_coach_user_id <> coach.id::text
  THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Profile onboarding inputs changed'; END IF;

  INSERT INTO public.game_platform_profiles AS profile
    (coach_id, metactf_role, synced_user_id, metactf_user_id, metactf_username, status,
     sync_error, last_synced_at, updated_at)
  VALUES (coach.id, 'coach', coach.id::text, p_provider_id, p_username, p_status::public.metactf_sync_status,
    NULL, pg_catalog.transaction_timestamp(), pg_catalog.transaction_timestamp())
  ON CONFLICT (coach_id) DO UPDATE
    SET metactf_role = EXCLUDED.metactf_role, synced_user_id = EXCLUDED.synced_user_id,
        metactf_user_id = EXCLUDED.metactf_user_id, metactf_username = EXCLUDED.metactf_username,
        status = EXCLUDED.status, sync_error = EXCLUDED.sync_error,
        last_synced_at = EXCLUDED.last_synced_at, updated_at = EXCLUDED.updated_at
    WHERE profile.status NOT IN ('approved', 'user_created') OR profile.status IS NULL
      OR (profile.synced_user_id = EXCLUDED.synced_user_id
        AND EXCLUDED.status IN ('approved', 'user_created'))
  RETURNING true INTO saved;
  IF saved IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Profile onboarding inputs changed'; END IF;
  RETURN true;
END;
$record_coach$;

CREATE OR REPLACE FUNCTION public.complete_profile_onboarding_job(
  p_job_id uuid, p_attempt integer, p_provider_id integer, p_username text, p_status text,
  p_observed_email text, p_observed_coach_binding text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $complete_onboarding$
DECLARE
  payload jsonb;
  competitor public.competitors;
  coach public.profiles;
  binding text;
  email text;
  synced_at timestamptz := pg_catalog.transaction_timestamp();
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  SELECT job.payload INTO payload
  FROM public.job_queue job
  WHERE job.id = p_job_id AND job.attempts = p_attempt AND job.status = 'running'
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' = 'profile_update'
  FOR SHARE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(payload) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(payload->'competitorIds') IS DISTINCT FROM 'array'
    OR pg_catalog.jsonb_typeof(payload->'coachId') IS DISTINCT FROM 'string'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  IF pg_catalog.jsonb_array_length(payload->'competitorIds') <> 1
    OR pg_catalog.jsonb_typeof(payload->'competitorIds'->0) IS DISTINCT FROM 'string'
    OR NOT pg_catalog.pg_input_is_valid(payload->'competitorIds'->>0, 'uuid')
    OR NOT pg_catalog.pg_input_is_valid(payload->>'coachId', 'uuid')
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  SELECT c.* INTO competitor FROM public.competitors c
  WHERE c.id = (payload->'competitorIds'->>0)::uuid AND c.coach_id = (payload->>'coachId')::uuid
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  SELECT p.* INTO coach FROM public.profiles p WHERE p.id = competitor.coach_id AND p.role = 'coach' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  IF p_provider_id IS NULL OR p_provider_id <= 0 OR pg_catalog.length(p_username) > 128
    OR p_status IS NULL OR p_status NOT IN ('pending', 'user_created', 'approved', 'denied', 'error')
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile onboarding provider result'; END IF;

  IF competitor.game_platform_id = competitor.id::text
    OR competitor.status IS NULL OR competitor.status NOT IN ('profile', 'compliance') THEN RETURN false; END IF;
  binding := NULLIF(competitor.syned_coach_user_id, '');
  IF binding IS NULL THEN
    SELECT NULLIF(profile.synced_user_id, '') INTO binding
    FROM public.game_platform_profiles profile
    WHERE profile.coach_id = coach.id AND profile.metactf_role = 'coach'
      AND profile.status IN ('approved', 'user_created')
    FOR SHARE;
  END IF;
  email := COALESCE(NULLIF(competitor.email_personal, ''), NULLIF(competitor.email_school, ''));
  IF email IS NULL OR email IS DISTINCT FROM p_observed_email
    OR binding IS NULL OR binding IS DISTINCT FROM p_observed_coach_binding
  THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Profile onboarding inputs changed'; END IF;

  INSERT INTO public.game_platform_profiles
    (competitor_id, metactf_role, synced_user_id, metactf_user_id, metactf_username, status,
     sync_error, last_synced_at, updated_at)
  VALUES (competitor.id, 'user', competitor.id::text, p_provider_id, p_username, p_status::public.metactf_sync_status,
    NULL, synced_at, synced_at)
  ON CONFLICT (competitor_id) DO UPDATE
    SET metactf_role = EXCLUDED.metactf_role, synced_user_id = EXCLUDED.synced_user_id,
        metactf_user_id = EXCLUDED.metactf_user_id, metactf_username = EXCLUDED.metactf_username,
        status = EXCLUDED.status, sync_error = EXCLUDED.sync_error,
        last_synced_at = EXCLUDED.last_synced_at, updated_at = EXCLUDED.updated_at;

  competitor.game_platform_id := competitor.id::text;
  UPDATE public.competitors
  SET game_platform_id = competitor.game_platform_id, game_platform_synced_at = synced_at,
      game_platform_sync_error = NULL, game_platform_onboarding_email = email,
      status = public.derive_competitor_status(competitor)
  WHERE id = competitor.id;

  INSERT INTO public.game_platform_stats (competitor_id, challenges_completed, monthly_ctf_challenges, total_score)
  SELECT competitor.id, 0, 0, 0
  WHERE NOT EXISTS (SELECT FROM public.game_platform_stats stats WHERE stats.competitor_id = competitor.id);

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (NULL, 'data_disclosed_game_platform', 'competitor', competitor.id, pg_catalog.jsonb_build_object(
    'disclosed_to', 'MetaCTF Game Platform',
    'purpose', 'Competitor onboarding for cybersecurity competition participation',
    'data_fields', pg_catalog.jsonb_build_array('first_name', 'last_name',
      CASE WHEN NULLIF(competitor.email_personal, '') IS NULL THEN 'email_school' ELSE 'email_personal' END,
      'grade', 'division'),
    'disclosure_date', synced_at
  ));
  RETURN true;
END;
$complete_onboarding$;

CREATE OR REPLACE FUNCTION public.record_profile_onboarding_failure(p_job_id uuid, p_attempt integer, p_reason text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $record_failure$
DECLARE
  payload jsonb;
  competitor public.competitors;
  coach public.profiles;
  reason text;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  SELECT job.payload INTO payload
  FROM public.job_queue job
  WHERE job.id = p_job_id AND job.attempts = p_attempt AND job.status = 'running'
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' = 'profile_update'
  FOR SHARE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(payload) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(payload->'competitorIds') IS DISTINCT FROM 'array'
    OR pg_catalog.jsonb_typeof(payload->'coachId') IS DISTINCT FROM 'string'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  IF pg_catalog.jsonb_array_length(payload->'competitorIds') <> 1
    OR pg_catalog.jsonb_typeof(payload->'competitorIds'->0) IS DISTINCT FROM 'string'
    OR NOT pg_catalog.pg_input_is_valid(payload->'competitorIds'->>0, 'uuid')
    OR NOT pg_catalog.pg_input_is_valid(payload->>'coachId', 'uuid')
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  SELECT c.* INTO competitor FROM public.competitors c
  WHERE c.id = (payload->'competitorIds'->>0)::uuid AND c.coach_id = (payload->>'coachId')::uuid
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;
  SELECT p.* INTO coach FROM public.profiles p WHERE p.id = competitor.coach_id AND p.role = 'coach' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied'; END IF;

  reason := CASE p_reason
    WHEN 'missing_email' THEN 'Missing email for Game Platform onboarding'
    WHEN 'coach_unavailable' THEN 'Game Platform coach is unavailable'
    WHEN 'provider_failed' THEN 'Profile Game Platform onboarding failed'
  END;
  IF reason IS NULL
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile onboarding failure category'; END IF;
  IF competitor.game_platform_id = competitor.id::text
    OR competitor.status IS NULL OR competitor.status NOT IN ('profile', 'compliance') THEN RETURN false; END IF;

  UPDATE public.competitors SET game_platform_sync_error = reason WHERE id = competitor.id;
  INSERT INTO public.game_platform_profiles (competitor_id, metactf_role, status, sync_error)
  VALUES (competitor.id, 'user', 'error', reason)
  ON CONFLICT (competitor_id) DO UPDATE
    SET status = EXCLUDED.status, sync_error = EXCLUDED.sync_error, last_synced_at = NULL,
        updated_at = pg_catalog.transaction_timestamp();
  RETURN true;
END;
$record_failure$;

REVOKE ALL ON FUNCTION public.read_profile_onboarding_job(uuid, integer),
  public.record_profile_onboarding_coach(uuid, integer, integer, text, text),
  public.complete_profile_onboarding_job(uuid, integer, integer, text, text, text, text),
  public.record_profile_onboarding_failure(uuid, integer, text) FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.read_profile_onboarding_job(uuid, integer) TO coach_app;
GRANT EXECUTE ON FUNCTION public.record_profile_onboarding_coach(uuid, integer, integer, text, text) TO coach_app;
GRANT EXECUTE ON FUNCTION public.complete_profile_onboarding_job(uuid, integer, integer, text, text, text, text) TO coach_app;
GRANT EXECUTE ON FUNCTION public.record_profile_onboarding_failure(uuid, integer, text) TO coach_app;
COMMENT ON FUNCTION public.read_profile_onboarding_job(uuid, integer) IS 'coach-dashboard B3s claimed profile onboarding';
COMMENT ON FUNCTION public.record_profile_onboarding_coach(uuid, integer, integer, text, text) IS 'coach-dashboard B3s claimed profile onboarding';
COMMENT ON FUNCTION public.complete_profile_onboarding_job(uuid, integer, integer, text, text, text, text) IS 'coach-dashboard B3s claimed profile onboarding';
COMMENT ON FUNCTION public.record_profile_onboarding_failure(uuid, integer, text) IS 'coach-dashboard B3s claimed profile onboarding';

DO $acl$
DECLARE
  routine oid;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  app_role oid := 'coach_app'::regrole;
BEGIN
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    FOREACH routine IN ARRAY ARRAY['public.read_profile_onboarding_job(uuid, integer)'::regprocedure::oid, 'public.record_profile_onboarding_coach(uuid, integer, integer, text, text)'::regprocedure::oid, 'public.complete_profile_onboarding_job(uuid, integer, integer, text, text, text, text)'::regprocedure::oid, 'public.record_profile_onboarding_failure(uuid, integer, text)'::regprocedure::oid] LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = app_role)
        OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Profile onboarding routine effective ACL differs'; END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = ANY(ARRAY['public.read_profile_onboarding_job(uuid, integer)'::regprocedure::oid, 'public.record_profile_onboarding_coach(uuid, integer, integer, text, text)'::regprocedure::oid, 'public.complete_profile_onboarding_job(uuid, integer, integer, text, text, text, text)'::regprocedure::oid, 'public.record_profile_onboarding_failure(uuid, integer, text)'::regprocedure::oid])
      AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, app_role)
        OR (acl.grantee = app_role AND acl.is_grantable))
  )
  THEN RAISE EXCEPTION 'Profile onboarding routine direct ACL differs'; END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
