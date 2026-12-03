-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: b959bbaf0fdcd101c816eb27e5d685dd1afb4bf33da4aa6efb294548e6fb674d
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class object_table WHERE object_table.oid = to_regclass('storage.objects')
      AND (object_table.relowner = 'postgres'::regrole OR COALESCE(
        (NULLIF(current_setting('supautils.policy_grants', true), '')::jsonb->'postgres') ? 'storage.objects', false
      ))
  ) OR EXISTS (
    SELECT FROM (VALUES
      ('public', 'agreements', 'id', 'uuid'::regtype),
      ('public', 'agreements', 'competitor_id', 'uuid'::regtype),
      ('public', 'agreements', 'request_id', 'text'::regtype),
      ('public', 'agreements', 'provider', 'text'::regtype),
      ('public', 'agreements', 'status', 'text'::regtype),
      ('public', 'agreements', 'template_kind', 'text'::regtype),
      ('public', 'agreements', 'metadata', 'jsonb'::regtype),
      ('public', 'agreements', 'updated_at', 'timestamptz'::regtype),
      ('public', 'agreements', 'completion_source', 'public.completion_source'::regtype),
      ('public', 'agreements', 'signed_pdf_path', 'text'::regtype),
      ('public', 'competitors', 'id', 'uuid'::regtype),
      ('public', 'competitors', 'coach_id', 'uuid'::regtype),
      ('public', 'competitors', 'status', 'text'::regtype),
      ('public', 'competitors', 'participation_agreement_date', 'timestamptz'::regtype),
      ('public', 'competitors', 'media_release_date', 'timestamptz'::regtype),
      ('public', 'competitors', 'grade', 'text'::regtype),
      ('public', 'competitors', 'gender', 'text'::regtype),
      ('public', 'competitors', 'race', 'text'::regtype),
      ('public', 'competitors', 'ethnicity', 'text'::regtype),
      ('public', 'competitors', 'level_of_technology', 'text'::regtype),
      ('public', 'competitors', 'years_competing', 'integer'::regtype),
      ('public', 'competitors', 'is_18_or_over', 'boolean'::regtype),
      ('public', 'competitors', 'email_school', 'text'::regtype),
      ('public', 'competitors', 'parent_name', 'text'::regtype),
      ('public', 'competitors', 'parent_email', 'text'::regtype),
      ('public', 'competitors', 'game_platform_id', 'text'::regtype),
      ('public', 'activity_logs', 'user_id', 'uuid'::regtype),
      ('public', 'activity_logs', 'action', 'text'::regtype),
      ('public', 'activity_logs', 'entity_type', 'text'::regtype),
      ('public', 'activity_logs', 'entity_id', 'uuid'::regtype),
      ('public', 'activity_logs', 'metadata', 'jsonb'::regtype),
      ('public', 'job_queue', 'id', 'uuid'::regtype),
      ('public', 'job_queue', 'task_type', 'text'::regtype),
      ('public', 'job_queue', 'status', 'text'::regtype),
      ('public', 'job_queue', 'payload', 'jsonb'::regtype),
      ('public', 'job_queue', 'attempts', 'integer'::regtype),
      ('storage', 'objects', 'bucket_id', 'text'::regtype),
      ('storage', 'objects', 'name', 'text'::regtype),
      ('storage', 'objects', 'archived_at', 'timestamptz'::regtype),
      ('storage', 'objects', 'is_delete_marker', 'boolean'::regtype),
      ('storage', 'buckets', 'id', 'text'::regtype),
      ('storage', 'buckets', 'name', 'text'::regtype),
      ('storage', 'buckets', 'public', 'boolean'::regtype)
    ) AS expected(schema_name, relation_name, column_name, column_type)
    LEFT JOIN pg_class relation
      ON relation.oid = to_regclass(expected.schema_name || '.' || expected.relation_name)
    LEFT JOIN pg_attribute field ON field.attrelid = relation.oid AND field.attname = expected.column_name
      AND field.attnum > 0 AND NOT field.attisdropped
    WHERE relation.oid IS NULL OR relation.relkind <> 'r'
      OR (expected.schema_name = 'public' AND (relation.relowner <> 'postgres'::regrole OR NOT relation.relrowsecurity))
      OR (expected.schema_name = 'storage' AND relation.relowner NOT IN ('postgres'::regrole, 'supabase_storage_admin'::regrole))
      OR (expected.relation_name = 'objects' AND (NOT relation.relrowsecurity OR relation.relforcerowsecurity))
      OR field.atttypid IS DISTINCT FROM expected.column_type
  )
    OR to_regprocedure('public.derive_competitor_status(public.competitors)') IS NULL
    OR to_regprocedure('public.job_queue_enqueue(text,jsonb,timestamptz,integer)') IS NULL
    OR to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL
    OR to_regprocedure('extensions.digest(text,text)') IS NULL
    OR EXISTS (
      SELECT FROM pg_namespace n WHERE n.nspname = 'zoho_webhook_security'
        AND (n.nspowner <> 'postgres'::regrole OR obj_description(n.oid, 'pg_namespace')
          IS DISTINCT FROM 'coach-dashboard B3u private Zoho completions')
    ) OR EXISTS (
      SELECT FROM pg_class c WHERE c.oid = to_regclass('zoho_webhook_security.pending_completions')
        AND (c.relkind <> 'r' OR c.relowner <> 'postgres'::regrole OR obj_description(c.oid, 'pg_class')
          IS DISTINCT FROM 'coach-dashboard B3u private Zoho completions')
    ) OR EXISTS (
      SELECT FROM pg_proc p JOIN (VALUES
      ('public', 'admit_zoho_webhook_event', 'public.admit_zoho_webhook_event(text, text)'),
      ('public', 'begin_zoho_agreement_completion', 'public.begin_zoho_agreement_completion(uuid, integer)'),
      ('public', 'complete_zoho_agreement_job', 'public.complete_zoho_agreement_job(uuid, integer)'),
      ('zoho_webhook_security', 'can_insert_signed_pdf', 'zoho_webhook_security.can_insert_signed_pdf(text)')
      ) expected(schema_name, routine_name, signature)
        ON p.pronamespace = to_regnamespace(expected.schema_name) AND p.proname = expected.routine_name
      WHERE p.oid IS DISTINCT FROM to_regprocedure(expected.signature)::oid
        OR p.proowner <> 'postgres'::regrole OR obj_description(p.oid, 'pg_proc')
          IS DISTINCT FROM 'coach-dashboard B3u scoped Zoho webhook'
    ) OR EXISTS (
      SELECT FROM (VALUES
        ('public.read_profile_onboarding_job(uuid,integer)'),
        ('public.record_profile_onboarding_coach(uuid,integer,integer,text,text)'),
        ('public.complete_profile_onboarding_job(uuid,integer,integer,text,text,text,text)'),
        ('public.record_profile_onboarding_failure(uuid,integer,text)')
      ) expected(signature)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure(expected.signature)
      WHERE p.oid IS NULL OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3s claimed profile onboarding'
    ) OR EXISTS (
      SELECT FROM pg_policy policy
      WHERE policy.polrelid = 'storage.objects'::regclass AND policy.polname = 'zoho_webhook_insert_reserved_pdf'
        AND (policy.polcmd <> 'a' OR policy.polroles <> ARRAY['coach_app'::regrole::oid] OR NOT policy.polpermissive
          OR policy.polqual IS NOT NULL OR pg_get_expr(policy.polwithcheck, policy.polrelid)
            IS DISTINCT FROM '((bucket_id = ''signatures''::text) AND zoho_webhook_security.can_insert_signed_pdf(name))')
    )
  THEN RAISE EXCEPTION 'Zoho webhook migration prerequisites do not match'; END IF;
END;
$preflight$;

INSERT INTO storage.buckets (id, name, public)
VALUES ('signatures', 'signatures', false)
ON CONFLICT (id) DO NOTHING;

DO $private_bucket$
BEGIN
  IF NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'signatures' AND public IS FALSE)
  THEN RAISE EXCEPTION 'Zoho signatures bucket must be private'; END IF;
END;
$private_bucket$;

CREATE SCHEMA IF NOT EXISTS zoho_webhook_security AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA zoho_webhook_security FROM PUBLIC, anon, authenticated, authenticator,
  service_role, coach_ingress, coach_app, coach_admin;
COMMENT ON SCHEMA zoho_webhook_security IS 'coach-dashboard B3u private Zoho completions';

CREATE TABLE IF NOT EXISTS zoho_webhook_security.pending_completions (
  agreement_id uuid PRIMARY KEY REFERENCES public.agreements(id) ON DELETE CASCADE,
  request_id text NOT NULL UNIQUE CHECK (request_id ~ '^[0-9]{1,32}$'),
  job_id uuid NOT NULL UNIQUE REFERENCES public.job_queue(id) ON DELETE CASCADE,
  attempt integer NOT NULL CHECK (attempt > 0),
  expires_at timestamptz NOT NULL
);
ALTER TABLE zoho_webhook_security.pending_completions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE zoho_webhook_security.pending_completions FROM PUBLIC, anon, authenticated, authenticator,
  service_role, coach_ingress, coach_app, coach_admin;
COMMENT ON TABLE zoho_webhook_security.pending_completions IS 'coach-dashboard B3u private Zoho completions';

CREATE OR REPLACE FUNCTION zoho_webhook_security.can_insert_signed_pdf(p_name text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $can_insert_pdf$
  SELECT pg_catalog.current_setting('role', true) = 'coach_app'
    AND p_name ~ '^signed/[0-9]{1,32}\.pdf$'
    AND EXISTS (
      SELECT FROM zoho_webhook_security.pending_completions reservation
      JOIN public.agreements agreement ON agreement.id = reservation.agreement_id
      JOIN public.job_queue job ON job.id = reservation.job_id AND job.attempts = reservation.attempt
        AND job.status = 'running' AND job.task_type = 'zoho_complete_agreement'
        AND job.payload->>'agreementId' = reservation.agreement_id::text
      JOIN storage.buckets bucket ON bucket.id = 'signatures' AND bucket.public IS FALSE
      WHERE reservation.request_id = pg_catalog.substring(p_name, '^signed/([0-9]{1,32})\.pdf$')
        AND reservation.expires_at > pg_catalog.clock_timestamp()
        AND agreement.provider = 'zoho' AND agreement.request_id = reservation.request_id
        AND agreement.status NOT IN ('completed', 'completed_manual', 'print_ready')
        AND (agreement.metadata->'isPrintMode') IS DISTINCT FROM 'true'::jsonb
        AND NOT EXISTS (
          SELECT FROM public.agreements duplicate
          WHERE duplicate.provider = 'zoho' AND duplicate.request_id = reservation.request_id
            AND duplicate.id <> reservation.agreement_id
        )
    );
$can_insert_pdf$;

CREATE OR REPLACE FUNCTION public.admit_zoho_webhook_event(p_request_id text, p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $admit_zoho$
DECLARE
  agreement_ids uuid[];
  agreement public.agreements;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_ingress'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho webhook scope denied'; END IF;
  IF p_request_id IS NULL OR p_request_id !~ '^[0-9]{1,32}$'
    OR p_status IS NULL OR p_status NOT IN ('completed', 'sent', 'declined', 'expired')
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Zoho webhook event'; END IF;

  SELECT pg_catalog.array_agg(candidate.id) INTO agreement_ids FROM (
    SELECT a.id FROM public.agreements a WHERE a.provider = 'zoho' AND a.request_id = p_request_id
    ORDER BY a.id LIMIT 2 FOR UPDATE
  ) candidate;
  IF pg_catalog.cardinality(agreement_ids) IS DISTINCT FROM 1
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'missing'); END IF;
  SELECT a.* INTO agreement FROM public.agreements a WHERE a.id = agreement_ids[1];

  IF agreement.status IN ('completed', 'completed_manual')
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'already_completed'); END IF;
  IF agreement.status = 'print_ready' OR agreement.metadata->'isPrintMode' = 'true'::jsonb THEN
    UPDATE public.agreements SET status = 'print_ready', updated_at = pg_catalog.transaction_timestamp()
    WHERE id = agreement.id AND status IS DISTINCT FROM 'print_ready';
    RETURN pg_catalog.jsonb_build_object('outcome', 'print_mode');
  END IF;

  IF p_status <> 'completed' THEN
    UPDATE public.agreements SET status = p_status, updated_at = pg_catalog.transaction_timestamp()
    WHERE id = agreement.id AND status IS DISTINCT FROM p_status
      AND (p_status <> 'sent' OR status NOT IN ('declined', 'expired', 'viewed', 'cancelled'));
    RETURN pg_catalog.jsonb_build_object('outcome', 'recorded');
  END IF;

  IF EXISTS (
    SELECT FROM public.job_queue job WHERE job.task_type = 'zoho_complete_agreement'
      AND job.status IN ('pending','running') AND job.payload->>'agreementId' = agreement.id::text
  ) THEN RETURN pg_catalog.jsonb_build_object('outcome', 'duplicate'); END IF;

  IF (public.job_queue_enqueue('zoho_complete_agreement',
    pg_catalog.jsonb_build_object('agreementId', agreement.id), pg_catalog.transaction_timestamp(), 5)).id IS NULL
  THEN RAISE EXCEPTION 'Zoho completion queue did not admit the agreement'; END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'queued');
END;
$admit_zoho$;

CREATE OR REPLACE FUNCTION public.begin_zoho_agreement_completion(p_job_id uuid, p_attempt integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $begin_zoho$
DECLARE
  payload jsonb;
  target_id uuid;
  agreement public.agreements;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho completion claim denied'; END IF;

  SELECT job.payload INTO payload FROM public.job_queue job
  WHERE job.id = p_job_id AND job.attempts = p_attempt AND p_attempt > 0
    AND job.status = 'running' AND job.task_type = 'zoho_complete_agreement'
  FOR SHARE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(payload) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(payload->'agreementId') IS DISTINCT FROM 'string'
    OR NOT pg_catalog.pg_input_is_valid(payload->>'agreementId', 'uuid')
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho completion claim denied'; END IF;
  target_id := (payload->>'agreementId')::uuid;

  SELECT a.* INTO agreement FROM public.agreements a
  WHERE a.id = target_id AND a.provider = 'zoho' AND a.request_id ~ '^[0-9]{1,32}$'
  FOR UPDATE;
  IF NOT FOUND OR EXISTS (
    SELECT FROM public.agreements duplicate
    WHERE duplicate.provider = 'zoho' AND duplicate.request_id = agreement.request_id AND duplicate.id <> agreement.id
  ) THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho completion claim denied'; END IF;
  IF agreement.status IN ('completed', 'completed_manual')
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'already_completed'); END IF;
  IF agreement.status = 'print_ready' OR agreement.metadata->'isPrintMode' = 'true'::jsonb
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'print_mode'); END IF;

  INSERT INTO zoho_webhook_security.pending_completions AS reserved(agreement_id, request_id, job_id, attempt, expires_at)
  VALUES (agreement.id, agreement.request_id, p_job_id, p_attempt, pg_catalog.clock_timestamp() + interval '5 minutes')
  ON CONFLICT (agreement_id) DO UPDATE
  SET request_id = EXCLUDED.request_id, job_id = EXCLUDED.job_id, attempt = EXCLUDED.attempt,
      expires_at = EXCLUDED.expires_at
  WHERE reserved.job_id = EXCLUDED.job_id OR reserved.expires_at <= pg_catalog.clock_timestamp()
    OR NOT EXISTS (SELECT FROM public.job_queue job
      WHERE job.id = reserved.job_id AND job.attempts = reserved.attempt AND job.status = 'running');
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Zoho completion already reserved'; END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'ready', 'requestId', agreement.request_id);
END;
$begin_zoho$;

CREATE OR REPLACE FUNCTION public.complete_zoho_agreement_job(p_job_id uuid, p_attempt integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $complete_zoho$
DECLARE
  payload jsonb;
  target_id uuid;
  reservation zoho_webhook_security.pending_completions;
  agreement public.agreements;
  competitor public.competitors;
  pdf_path text;
  previous_status text;
  completed_at timestamptz;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho completion claim denied'; END IF;

  SELECT job.payload INTO payload FROM public.job_queue job
  WHERE job.id = p_job_id AND job.attempts = p_attempt AND p_attempt > 0
    AND job.status = 'running' AND job.task_type = 'zoho_complete_agreement'
  FOR SHARE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(payload) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(payload->'agreementId') IS DISTINCT FROM 'string'
    OR NOT pg_catalog.pg_input_is_valid(payload->>'agreementId', 'uuid')
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho completion claim denied'; END IF;
  target_id := (payload->>'agreementId')::uuid;

  SELECT r.* INTO reservation FROM zoho_webhook_security.pending_completions r
  WHERE r.agreement_id = target_id AND r.job_id = p_job_id AND r.attempt = p_attempt
    AND r.expires_at > pg_catalog.clock_timestamp();
  IF NOT FOUND THEN RETURN false; END IF;

  -- Match the lock order used by other consent writers and revalidate after locking.
  SELECT c.* INTO competitor FROM public.competitors c
  JOIN public.agreements a ON a.competitor_id = c.id
  WHERE a.id = reservation.agreement_id FOR UPDATE OF c;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT a.* INTO agreement FROM public.agreements a
  WHERE a.id = reservation.agreement_id AND a.competitor_id = competitor.id
    AND a.provider = 'zoho' AND a.request_id = reservation.request_id
  FOR UPDATE;
  IF NOT FOUND OR EXISTS (
    SELECT FROM public.agreements duplicate
    WHERE duplicate.provider = 'zoho' AND duplicate.request_id = agreement.request_id AND duplicate.id <> agreement.id
  ) THEN RETURN false; END IF;

  SELECT r.* INTO reservation FROM zoho_webhook_security.pending_completions r
  WHERE r.agreement_id = agreement.id AND r.job_id = p_job_id AND r.attempt = p_attempt
    AND r.expires_at > pg_catalog.clock_timestamp()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF agreement.status IN ('completed', 'completed_manual') THEN
    DELETE FROM zoho_webhook_security.pending_completions WHERE agreement_id = agreement.id;
    RETURN true;
  END IF;
  IF agreement.status = 'print_ready' OR agreement.metadata->'isPrintMode' = 'true'::jsonb
    OR agreement.template_kind NOT IN ('minor', 'adult')
  THEN RETURN false; END IF;

  pdf_path := 'signed/' || agreement.request_id || '.pdf';
  PERFORM FROM storage.objects object JOIN storage.buckets bucket ON bucket.id = object.bucket_id
  WHERE bucket.id = 'signatures' AND bucket.public IS FALSE AND object.name = pdf_path
    AND object.archived_at IS NULL AND NOT object.is_delete_marker
  FOR SHARE OF object;
  IF NOT FOUND THEN RETURN false; END IF;

  completed_at := pg_catalog.clock_timestamp();
  previous_status := competitor.status;
  IF agreement.template_kind = 'adult' THEN
    competitor.participation_agreement_date := completed_at;
  ELSE
    competitor.media_release_date := completed_at;
  END IF;
  competitor.status := public.derive_competitor_status(competitor);
  UPDATE public.competitors c
  SET participation_agreement_date = competitor.participation_agreement_date,
      media_release_date = competitor.media_release_date, status = competitor.status
  WHERE c.id = competitor.id;

  UPDATE public.agreements a SET status = 'completed', completion_source = 'zoho',
      signed_pdf_path = pdf_path, updated_at = completed_at WHERE a.id = agreement.id;

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (NULL, 'agreement_signed', 'agreement', agreement.id, pg_catalog.jsonb_build_object(
    'competitor_id', competitor.id, 'provider', 'zoho', 'request_id', agreement.request_id,
    'signed_at', completed_at, 'signed_via', 'zoho_webhook', 'system_actor', 'zoho_webhook',
    'template_kind', agreement.template_kind
  ));

  IF competitor.status = 'profile' AND previous_status IS DISTINCT FROM 'profile' THEN
    IF (public.job_queue_enqueue('game_platform_onboard_competitors', pg_catalog.jsonb_build_object(
      'competitorIds', ARRAY[competitor.id], 'coachId', competitor.coach_id,
      'onlyActive', false, 'source', 'agreement_completed'
    ), completed_at, 5)).id IS NULL
    THEN RAISE EXCEPTION 'Agreement onboarding queue did not admit the completed row'; END IF;
  END IF;

  DELETE FROM zoho_webhook_security.pending_completions WHERE agreement_id = agreement.id;
  RETURN true;
END;
$complete_zoho$;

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
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' IN ('profile_update', 'agreement_completed')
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
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' IN ('profile_update', 'agreement_completed')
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
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' IN ('profile_update', 'agreement_completed')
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
    AND job.task_type = 'game_platform_onboard_competitors' AND job.payload->>'source' IN ('profile_update', 'agreement_completed')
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

REVOKE ALL ON FUNCTION public.admit_zoho_webhook_event(text, text),
  public.begin_zoho_agreement_completion(uuid, integer),
  public.complete_zoho_agreement_job(uuid, integer),
  zoho_webhook_security.can_insert_signed_pdf(text) FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.admit_zoho_webhook_event(text, text) TO coach_ingress;
GRANT EXECUTE ON FUNCTION public.begin_zoho_agreement_completion(uuid, integer) TO coach_app;
GRANT EXECUTE ON FUNCTION public.complete_zoho_agreement_job(uuid, integer) TO coach_app;
GRANT EXECUTE ON FUNCTION zoho_webhook_security.can_insert_signed_pdf(text) TO coach_app;
COMMENT ON FUNCTION public.admit_zoho_webhook_event(text, text) IS 'coach-dashboard B3u scoped Zoho webhook';
COMMENT ON FUNCTION public.begin_zoho_agreement_completion(uuid, integer) IS 'coach-dashboard B3u scoped Zoho webhook';
COMMENT ON FUNCTION public.complete_zoho_agreement_job(uuid, integer) IS 'coach-dashboard B3u scoped Zoho webhook';
COMMENT ON FUNCTION zoho_webhook_security.can_insert_signed_pdf(text) IS 'coach-dashboard B3u scoped Zoho webhook';

GRANT USAGE ON SCHEMA storage TO coach_app;
GRANT INSERT ON TABLE storage.objects TO coach_app;

DROP POLICY IF EXISTS zoho_webhook_insert_reserved_pdf ON storage.objects;
CREATE POLICY zoho_webhook_insert_reserved_pdf ON storage.objects FOR INSERT TO coach_app
WITH CHECK (bucket_id = 'signatures' AND zoho_webhook_security.can_insert_signed_pdf(name));

DO $acl$
DECLARE
  expected record;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  worker_role oid := 'coach_app'::regrole;
BEGIN
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid,'authenticated'::regrole::oid,'authenticator'::regrole::oid,
    'service_role'::regrole::oid,'coach_ingress'::regrole::oid,'coach_app'::regrole::oid,'coach_admin'::regrole::oid] LOOP
    IF has_schema_privilege(subject, 'zoho_webhook_security', 'USAGE,CREATE')
      OR has_any_column_privilege(subject, 'zoho_webhook_security.pending_completions', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'zoho_webhook_security.pending_completions', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'An API role can access Zoho reservations directly'; END IF;

    FOR expected IN SELECT * FROM (VALUES
      ('public.admit_zoho_webhook_event(text, text)'::regprocedure::oid, 'coach_ingress'::regrole::oid),
      ('public.begin_zoho_agreement_completion(uuid, integer)'::regprocedure::oid, 'coach_app'::regrole::oid),
      ('public.complete_zoho_agreement_job(uuid, integer)'::regprocedure::oid, 'coach_app'::regrole::oid),
      ('zoho_webhook_security.can_insert_signed_pdf(text)'::regprocedure::oid, 'coach_app'::regrole::oid)
    ) routines(routine, role) LOOP
      IF has_function_privilege(subject, expected.routine, 'EXECUTE') IS DISTINCT FROM (subject = expected.role)
        OR has_function_privilege(subject, expected.routine, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Zoho webhook effective routine ACL differs'; END IF;
    END LOOP;
  END LOOP;

  IF EXISTS (
    SELECT FROM pg_proc p JOIN (VALUES
      ('public.admit_zoho_webhook_event(text, text)'::regprocedure::oid, 'coach_ingress'::regrole::oid),
      ('public.begin_zoho_agreement_completion(uuid, integer)'::regprocedure::oid, 'coach_app'::regrole::oid),
      ('public.complete_zoho_agreement_job(uuid, integer)'::regprocedure::oid, 'coach_app'::regrole::oid),
      ('zoho_webhook_security.can_insert_signed_pdf(text)'::regprocedure::oid, 'coach_app'::regrole::oid)
    ) declared(routine, role) ON p.oid = declared.routine
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, declared.role)
      OR (acl.grantee = declared.role AND acl.is_grantable)
  ) OR EXISTS (SELECT FROM pg_policy WHERE polrelid = 'zoho_webhook_security.pending_completions'::regclass)
  THEN RAISE EXCEPTION 'Zoho webhook direct routine ACL or reservation policy differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['coach_ingress'::regrole::oid,'coach_app'::regrole::oid,'coach_admin'::regrole::oid] LOOP
    IF has_schema_privilege(subject, 'storage', 'USAGE') IS DISTINCT FROM (subject = worker_role)
      OR has_schema_privilege(subject, 'storage', 'CREATE,USAGE WITH GRANT OPTION')
      OR has_table_privilege(subject, 'storage.objects', 'INSERT') IS DISTINCT FROM (subject = worker_role)
      OR has_any_column_privilege(subject, 'storage.objects', 'INSERT') IS DISTINCT FROM (subject = worker_role)
      OR has_any_column_privilege(subject, 'storage.objects', 'SELECT,UPDATE,REFERENCES,INSERT WITH GRANT OPTION')
      OR has_table_privilege(subject, 'storage.objects', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR has_any_column_privilege(subject, 'storage.buckets', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'storage.buckets', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR pg_has_role(subject, 'anon', 'MEMBER')
    THEN RAISE EXCEPTION 'Zoho webhook Storage privileges differ'; END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT FROM pg_policy policy WHERE policy.polrelid = 'storage.objects'::regclass
      AND policy.polname = 'zoho_webhook_insert_reserved_pdf' AND policy.polcmd = 'a' AND policy.polpermissive
      AND policy.polroles = ARRAY[worker_role] AND policy.polqual IS NULL
      AND pg_get_expr(policy.polwithcheck, policy.polrelid) = '((bucket_id = ''signatures''::text) AND zoho_webhook_security.can_insert_signed_pdf(name))'
  ) OR EXISTS (
    SELECT FROM pg_policy policy CROSS JOIN LATERAL unnest(policy.polroles) permitted(role_oid)
    WHERE policy.polrelid = 'storage.objects'::regclass AND policy.polname <> 'zoho_webhook_insert_reserved_pdf'
      AND (CASE WHEN permitted.role_oid = 0 THEN true ELSE pg_has_role(worker_role, permitted.role_oid, 'USAGE') END)
  )
  THEN RAISE EXCEPTION 'Zoho webhook Storage policies differ'; END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
