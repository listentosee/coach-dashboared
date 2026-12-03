const scopeDenied = "RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile onboarding claim denied';"
const staleBinding = "RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Profile onboarding inputs changed';"
const invalidProvider = "RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile onboarding provider result';"

function admitClaim(lock: 'SHARE' | 'UPDATE', sourceFilter: string) {
  return `  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN ${scopeDenied} END IF;

  SELECT job.payload INTO payload
  FROM public.job_queue job
  WHERE job.id = p_job_id AND job.attempts = p_attempt AND job.status = 'running'
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' ${sourceFilter}
  FOR SHARE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(payload) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(payload->'competitorIds') IS DISTINCT FROM 'array'
    OR pg_catalog.jsonb_typeof(payload->'coachId') IS DISTINCT FROM 'string'
  THEN ${scopeDenied} END IF;
  IF pg_catalog.jsonb_array_length(payload->'competitorIds') <> 1
    OR pg_catalog.jsonb_typeof(payload->'competitorIds'->0) IS DISTINCT FROM 'string'
    OR NOT pg_catalog.pg_input_is_valid(payload->'competitorIds'->>0, 'uuid')
    OR NOT pg_catalog.pg_input_is_valid(payload->>'coachId', 'uuid')
  THEN ${scopeDenied} END IF;

  SELECT c.* INTO competitor FROM public.competitors c
  WHERE c.id = (payload->'competitorIds'->>0)::uuid AND c.coach_id = (payload->>'coachId')::uuid
  FOR ${lock};
  IF NOT FOUND THEN ${scopeDenied} END IF;
  SELECT p.* INTO coach FROM public.profiles p WHERE p.id = competitor.coach_id AND p.role = 'coach' FOR SHARE;
  IF NOT FOUND THEN ${scopeDenied} END IF;
`
}

const coachBinding = `  binding := NULLIF(competitor.syned_coach_user_id, '');
  IF binding IS NULL THEN
    SELECT NULLIF(profile.synced_user_id, '') INTO binding
    FROM public.game_platform_profiles profile
    WHERE profile.coach_id = coach.id AND profile.metactf_role = 'coach'
      AND profile.status IN ('approved', 'user_created')
    FOR SHARE;
  END IF;
`

const ineligible = `competitor.game_platform_id = competitor.id::text
    OR competitor.status IS NULL OR competitor.status NOT IN ('profile', 'compliance')`
const checkProvider = `  IF p_provider_id IS NULL OR p_provider_id <= 0 OR pg_catalog.length(p_username) > 128
    OR p_status IS NULL OR p_status NOT IN ('pending', 'user_created', 'approved', 'denied', 'error')
  THEN ${invalidProvider} END IF;
`

function renderProfileOnboardingDefinitions(sourceFilter: string) {
  return `CREATE OR REPLACE FUNCTION public.read_profile_onboarding_job(p_job_id uuid, p_attempt integer)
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
${admitClaim('SHARE', sourceFilter)}
  IF competitor.game_platform_id = competitor.id::text
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'already_synced'); END IF;
  IF competitor.status IS NULL OR competitor.status NOT IN ('profile', 'compliance')
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'requires_profile'); END IF;

${coachBinding}  RETURN pg_catalog.jsonb_build_object(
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
${admitClaim('UPDATE', sourceFilter)}${checkProvider}
  IF ${ineligible} THEN RETURN false; END IF;
  IF NULLIF(competitor.syned_coach_user_id, '') IS NOT NULL
    AND competitor.syned_coach_user_id <> coach.id::text
  THEN ${staleBinding} END IF;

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
  IF saved IS DISTINCT FROM true THEN ${staleBinding} END IF;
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
${admitClaim('UPDATE', sourceFilter)}${checkProvider}
  IF ${ineligible} THEN RETURN false; END IF;
${coachBinding}  email := COALESCE(NULLIF(competitor.email_personal, ''), NULLIF(competitor.email_school, ''));
  IF email IS NULL OR email IS DISTINCT FROM p_observed_email
    OR binding IS NULL OR binding IS DISTINCT FROM p_observed_coach_binding
  THEN ${staleBinding} END IF;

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
${admitClaim('UPDATE', sourceFilter)}
  reason := CASE p_reason
    WHEN 'missing_email' THEN 'Missing email for Game Platform onboarding'
    WHEN 'coach_unavailable' THEN 'Game Platform coach is unavailable'
    WHEN 'provider_failed' THEN 'Profile Game Platform onboarding failed'
  END;
  IF reason IS NULL
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid profile onboarding failure category'; END IF;
  IF ${ineligible} THEN RETURN false; END IF;

  UPDATE public.competitors SET game_platform_sync_error = reason WHERE id = competitor.id;
  INSERT INTO public.game_platform_profiles (competitor_id, metactf_role, status, sync_error)
  VALUES (competitor.id, 'user', 'error', reason)
  ON CONFLICT (competitor_id) DO UPDATE
    SET status = EXCLUDED.status, sync_error = EXCLUDED.sync_error, last_synced_at = NULL,
        updated_at = pg_catalog.transaction_timestamp();
  RETURN true;
END;
$record_failure$;`
}

export const profileOnboardingDefinitions = renderProfileOnboardingDefinitions("= 'profile_update'")
export const signedLinkOnboardingDefinitions = renderProfileOnboardingDefinitions("IN ('profile_update', 'agreement_completed')")
