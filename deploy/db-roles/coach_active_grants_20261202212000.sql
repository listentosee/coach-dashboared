-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 58e09fc4671a4c6fd36dd56543888a279da823a04f06ac08e93ab4c74fd3eb9e
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM (VALUES
      ('survey_results', 'id', 'uuid'::regtype),
      ('survey_results', 'type', 'text'::regtype),
      ('survey_results', 'competitor_id', 'uuid'::regtype),
      ('survey_results', 'coach_profile_id', 'uuid'::regtype),
      ('survey_results', 'competitor_certificate_id', 'uuid'::regtype),
      ('survey_results', 'fillout_submission_id', 'text'::regtype),
      ('survey_results', 'fillout_form_id', 'text'::regtype),
      ('survey_results', 'submitted_at', 'timestamptz'::regtype),
      ('survey_results', 'results_jsonb', 'jsonb'::regtype),
      ('competitor_certificates', 'id', 'uuid'::regtype),
      ('competitor_certificates', 'competitor_id', 'uuid'::regtype),
      ('competitor_certificates', 'claim_token', 'text'::regtype),
      ('competitor_certificates', 'survey_completed_at', 'timestamptz'::regtype),
      ('competitor_certificates', 'fillout_submission_id', 'text'::regtype),
      ('competitor_certificates', 'updated_at', 'timestamptz'::regtype),
      ('profiles', 'id', 'uuid'::regtype),
      ('profiles', 'role', 'public.user_role'::regtype),
      ('activity_logs', 'user_id', 'uuid'::regtype),
      ('activity_logs', 'action', 'text'::regtype),
      ('activity_logs', 'entity_type', 'text'::regtype),
      ('activity_logs', 'entity_id', 'uuid'::regtype),
      ('activity_logs', 'metadata', 'jsonb'::regtype),
      ('job_queue', 'id', 'uuid'::regtype),
      ('job_queue', 'task_type', 'text'::regtype),
      ('job_queue', 'status', 'text'::regtype),
      ('job_queue', 'payload', 'jsonb'::regtype),
      ('job_queue', 'attempts', 'integer'::regtype)
    ) expected(relation, field, field_type)
    LEFT JOIN pg_class relation ON relation.oid = to_regclass('public.' || expected.relation)
    LEFT JOIN pg_attribute attribute ON attribute.attrelid = relation.oid
      AND attribute.attname = expected.field AND attribute.attnum > 0 AND NOT attribute.attisdropped
    WHERE relation.oid IS NULL OR relation.relkind <> 'r' OR relation.relowner <> 'postgres'::regrole
      OR NOT relation.relrowsecurity OR relation.relforcerowsecurity
      OR attribute.atttypid IS DISTINCT FROM expected.field_type
      OR (expected.relation = 'activity_logs' AND expected.field IN ('user_id', 'entity_id') AND attribute.attnotnull)
  ) OR EXISTS (
    SELECT FROM (VALUES
      ('public.survey_results'::regclass, 'fillout_submission_id'),
      ('public.competitor_certificates'::regclass, 'claim_token')
    ) expected(relation, field)
    WHERE NOT EXISTS (
      SELECT FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.conrelid = expected.relation AND a.attname = expected.field
        AND c.contype = 'u' AND NOT c.condeferrable AND cardinality(c.conkey) = 1
    )
  ) OR NOT EXISTS (
    SELECT FROM pg_trigger t WHERE t.tgrelid = 'public.competitor_certificates'::regclass
      AND t.tgname = 'update_competitor_certificates_updated_at'
      AND t.tgenabled IN ('O', 'A') AND NOT t.tgisinternal AND t.tgtype = 19
      AND t.tgfoid = to_regprocedure('public.update_updated_at_column()')
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = to_regprocedure('public.job_queue_enqueue(text,jsonb,timestamptz,integer)')
      AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef
      AND p.prorettype = 'public.job_queue'::regtype AND NOT p.proretset
  ) OR EXISTS (
    SELECT FROM pg_namespace n WHERE n.nspname = 'fillout_survey_security'
      AND (n.nspowner <> 'postgres'::regrole OR obj_description(n.oid, 'pg_namespace') IS DISTINCT FROM 'coach-dashboard B3v scoped Fillout surveys')
  ) OR EXISTS (
    SELECT FROM pg_class c WHERE c.relnamespace = to_regnamespace('fillout_survey_security') AND c.relname = 'pending_enrichment'
      AND (c.relkind <> 'r' OR c.relowner <> 'postgres'::regrole OR obj_description(c.oid, 'pg_class') IS DISTINCT FROM 'coach-dashboard B3v scoped Fillout surveys')
  ) OR EXISTS (
    SELECT FROM pg_proc p JOIN (VALUES
      ('public', 'record_fillout_surveys', 'public.record_fillout_surveys(jsonb)'),
      ('public', 'begin_fillout_survey_enrichment', 'public.begin_fillout_survey_enrichment(uuid, integer)'),
      ('public', 'complete_fillout_survey_enrichment', 'public.complete_fillout_survey_enrichment(uuid, integer, text, text, jsonb, text)'),
      ('fillout_survey_security', 'valid_projection', 'fillout_survey_security.valid_projection(jsonb, text, text, text)'),
      ('fillout_survey_security', 'lock_claimed_survey', 'fillout_survey_security.lock_claimed_survey(uuid, integer)'),
      ('fillout_survey_security', 'projection', 'fillout_survey_security.projection(text, text, text, jsonb, boolean)'),
      ('fillout_survey_security', 'is_older_answer', 'fillout_survey_security.is_older_answer(text, jsonb)')
    ) expected(schema_name, routine_name, signature)
      ON p.pronamespace = to_regnamespace(expected.schema_name) AND p.proname = expected.routine_name
    WHERE p.oid IS DISTINCT FROM to_regprocedure(expected.signature)::oid OR p.proowner <> 'postgres'::regrole
      OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3v scoped Fillout surveys'
  ) THEN RAISE EXCEPTION 'Fillout survey migration prerequisites do not match'; END IF;
END;
$preflight$;

CREATE SCHEMA IF NOT EXISTS fillout_survey_security AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA fillout_survey_security FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
COMMENT ON SCHEMA fillout_survey_security IS 'coach-dashboard B3v scoped Fillout surveys';

-- Only the current pending/running job can change one survey. A more recent
-- delivery can supersede it without changing a running job's lifecycle state.
CREATE TABLE IF NOT EXISTS fillout_survey_security.pending_enrichment (
  survey_id uuid PRIMARY KEY REFERENCES public.survey_results(id) ON DELETE CASCADE,
  job_id uuid NOT NULL UNIQUE REFERENCES public.job_queue(id) ON DELETE CASCADE
);
ALTER TABLE fillout_survey_security.pending_enrichment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE fillout_survey_security.pending_enrichment FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
COMMENT ON TABLE fillout_survey_security.pending_enrichment IS 'coach-dashboard B3v scoped Fillout surveys';

CREATE OR REPLACE FUNCTION fillout_survey_security.valid_projection(
  questions jsonb, submission_time text, last_updated_at text, claim_token text
)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $projection_check$
BEGIN
  IF (submission_time IS NOT NULL AND (
    submission_time !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
    OR NOT pg_catalog.pg_input_is_valid(submission_time, 'timestamptz')
  )) OR (last_updated_at IS NOT NULL AND (
    last_updated_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
    OR NOT pg_catalog.pg_input_is_valid(last_updated_at, 'timestamptz')
  )) OR (claim_token IS NOT NULL AND claim_token !~ '^([0-9A-Fa-f]{48}|[A-Za-z0-9_-]{27})$')
    OR pg_catalog.jsonb_typeof(questions) IS DISTINCT FROM 'array'
  THEN RETURN false; END IF;

  RETURN pg_catalog.jsonb_array_length(questions) <= 32
    AND pg_catalog.octet_length(questions::text) <= 24576
    AND (claim_token IS NULL OR pg_catalog.strpos(questions::text, claim_token) = 0)
    AND NOT EXISTS (
      SELECT FROM pg_catalog.jsonb_array_elements(questions) item
      WHERE CASE WHEN pg_catalog.jsonb_typeof(item) <> 'object' THEN true ELSE
        item - ARRAY['id','name','type','value'] <> '{}'::jsonb
        OR NOT (item ?& ARRAY['id','name','type','value'])
        OR (item->>'id' IS NULL AND item->>'name' IS NULL)
        OR pg_catalog.jsonb_typeof(item->'id') NOT IN ('null','string')
        OR pg_catalog.jsonb_typeof(item->'name') NOT IN ('null','string')
        OR pg_catalog.jsonb_typeof(item->'type') NOT IN ('null','string')
        OR pg_catalog.lower(pg_catalog.btrim(item->>'id')) IN ('claimtoken','claim_token','claim-token')
        OR pg_catalog.lower(pg_catalog.btrim(item->>'name')) IN ('claimtoken','claim_token','claim-token')
        OR pg_catalog.octet_length(item->>'id') > 256
        OR pg_catalog.octet_length(item->>'name') > 256
        OR pg_catalog.octet_length(item->>'type') > 256
        OR pg_catalog.octet_length((item->'value')::text) > 12288
      END
    );
END;
$projection_check$;

CREATE OR REPLACE FUNCTION fillout_survey_security.projection(
  submission_id text, submission_time text, last_updated_at text, questions jsonb, enriched boolean
)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = ''
AS $projection$
  SELECT pg_catalog.jsonb_build_object(
    'submission', pg_catalog.jsonb_build_object('submissionId', submission_id,
      'submissionTime', submission_time, 'lastUpdatedAt', last_updated_at, 'questions', questions),
    'enriched_from_api', enriched
  )
$projection$;

CREATE OR REPLACE FUNCTION fillout_survey_security.is_older_answer(revision text, stored jsonb)
RETURNS boolean LANGUAGE sql STABLE SET search_path = ''
AS $older_answer$
  SELECT CASE WHEN revision IS NOT NULL AND pg_catalog.pg_input_is_valid(
    stored #>> '{submission,lastUpdatedAt}', 'timestamptz'
  ) THEN revision::timestamptz < (stored #>> '{submission,lastUpdatedAt}')::timestamptz ELSE false END
$older_answer$;

CREATE OR REPLACE FUNCTION public.record_fillout_surveys(p_submissions jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $record_surveys$
DECLARE
  entry jsonb;
  survey public.survey_results;
  certificate public.competitor_certificates;
  queued_job public.job_queue;
  audience text;
  submission_id text;
  form_id text;
  presented_claim text;
  hint uuid;
  coach_id uuid;
  questions jsonb;
  submission_time text;
  last_updated_at text;
  first_submitted_at timestamptz;
  first_delivery boolean;
  provider_only_refresh boolean;
  stored integer := 0;
  ignored integer := 0;
  queued integer := 0;
  hint_mismatches integer := 0;
BEGIN
  IF session_user <> 'authenticator' OR current_setting('role', true) IS DISTINCT FROM 'coach_ingress'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fillout survey admission denied'; END IF;
  IF jsonb_typeof(p_submissions) IS DISTINCT FROM 'array' OR octet_length(p_submissions::text) > 430080
  THEN RAISE EXCEPTION 'Fillout survey batch invalid'; END IF;
  IF jsonb_array_length(p_submissions) NOT BETWEEN 1 AND 16
  THEN RAISE EXCEPTION 'Fillout survey batch invalid'; END IF;

  -- One short transaction at a time. Batches and late completions can
  -- reference several of the same surveys/certificates in different orders.
  PERFORM pg_advisory_xact_lock(1252531196, 82373);
  FOR entry IN SELECT value FROM jsonb_array_elements(p_submissions) LOOP
    audience := entry->>'audience';
    submission_id := entry->>'submission_id';
    form_id := entry->>'form_id';
    presented_claim := entry->>'claim_token';
    questions := entry->'questions';
    submission_time := entry->>'submission_time';
    last_updated_at := entry->>'last_updated_at';
    IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR audience IS NULL OR audience NOT IN ('coach','competitor')
      OR COALESCE(submission_id, '') !~ '^[A-Za-z0-9_-]{1,128}$'
      OR (form_id IS NOT NULL AND form_id !~ '^[A-Za-z0-9_-]{1,128}$')
      OR (entry->>'hint' IS NOT NULL AND NOT pg_input_is_valid(entry->>'hint', 'uuid'))
      OR (audience = 'coach' AND presented_claim IS NOT NULL)
      OR (presented_claim IS NOT NULL AND (strpos(submission_id, presented_claim) > 0
        OR strpos(COALESCE(form_id, ''), presented_claim) > 0))
      OR NOT fillout_survey_security.valid_projection(questions, submission_time, last_updated_at, presented_claim)
    THEN
      ignored := ignored + 1;
      CONTINUE;
    END IF;
    hint := (entry->>'hint')::uuid;
    first_submitted_at := COALESCE(submission_time::timestamptz, last_updated_at::timestamptz, statement_timestamp());

    SELECT s.* INTO survey FROM public.survey_results s WHERE s.fillout_submission_id = submission_id FOR UPDATE;
    first_delivery := NOT FOUND;
    certificate := NULL;
    coach_id := NULL;
    IF audience = 'competitor' AND presented_claim IS NOT NULL THEN
      SELECT c.* INTO certificate FROM public.competitor_certificates c WHERE c.claim_token = presented_claim FOR UPDATE;
      IF FOUND AND hint IS NOT NULL AND hint <> certificate.competitor_id THEN
        hint_mismatches := hint_mismatches + 1;
      END IF;
    ELSIF audience = 'coach' AND hint IS NOT NULL THEN
      SELECT p.id INTO coach_id FROM public.profiles p WHERE p.id = hint AND p.role = 'coach' FOR SHARE;
    END IF;

    -- A late-bound certificate may receive a subsequent query-only notification
    -- without its claim. Refresh only from the provider and keep its binding.
    provider_only_refresh := NOT first_delivery AND audience = 'competitor' AND presented_claim IS NULL
      AND jsonb_array_length(questions) = 0 AND survey.competitor_certificate_id IS NOT NULL
      AND survey.competitor_id IS NOT NULL;
    IF NOT first_delivery AND (
      survey.type <> audience OR (survey.fillout_form_id IS NOT NULL AND form_id IS NOT NULL AND survey.fillout_form_id <> form_id)
      OR survey.coach_profile_id IS DISTINCT FROM coach_id
      OR (NOT provider_only_refresh AND (survey.competitor_id IS DISTINCT FROM certificate.competitor_id
        OR survey.competitor_certificate_id IS DISTINCT FROM certificate.id))
    ) THEN
      ignored := ignored + 1;
      CONTINUE;
    END IF;

    IF first_delivery THEN
      INSERT INTO public.survey_results (type, competitor_id, coach_profile_id, competitor_certificate_id,
        fillout_submission_id, fillout_form_id, submitted_at, results_jsonb)
      VALUES (audience, certificate.competitor_id, coach_id, certificate.id,
        submission_id, form_id, first_submitted_at,
        fillout_survey_security.projection(submission_id, submission_time, last_updated_at, questions, false))
      RETURNING * INTO survey;

      IF certificate.id IS NOT NULL THEN
        UPDATE public.competitor_certificates c
        SET survey_completed_at = survey.submitted_at,
          fillout_submission_id = COALESCE(c.fillout_submission_id, submission_id)
        WHERE c.id = certificate.id AND c.survey_completed_at IS NULL;
      END IF;

      INSERT INTO public.activity_logs(user_id, action, entity_type, entity_id, metadata)
      VALUES (NULL, CASE WHEN audience = 'competitor' THEN 'certificate_survey_submitted' ELSE 'coach_survey_submitted' END,
        CASE WHEN audience = 'competitor' THEN 'competitor_certificate' ELSE 'coach_profile' END,
        COALESCE(certificate.id, coach_id), jsonb_build_object(
          'fillout_submission_id', submission_id, 'fillout_form_id', form_id,
          'competitor_id', certificate.competitor_id, 'coach_profile_id', coach_id
        ));
    ELSIF jsonb_array_length(questions) > 0 THEN
      IF fillout_survey_security.is_older_answer(last_updated_at, survey.results_jsonb) THEN
        ignored := ignored + 1;
        CONTINUE;
      END IF;
      UPDATE public.survey_results s SET results_jsonb =
        fillout_survey_security.projection(submission_id, submission_time, last_updated_at, questions, false)
      WHERE s.id = survey.id;
    END IF;

    IF jsonb_array_length(questions) > 0 THEN
      DELETE FROM fillout_survey_security.pending_enrichment pending WHERE pending.survey_id = survey.id;
    ELSIF NOT EXISTS (
      SELECT FROM fillout_survey_security.pending_enrichment pending
      JOIN public.job_queue job ON job.id = pending.job_id
      WHERE pending.survey_id = survey.id AND job.task_type = 'fillout_enrich_survey' AND job.status = 'pending'
    ) THEN
      queued_job := public.job_queue_enqueue('fillout_enrich_survey', jsonb_build_object('surveyId', survey.id), now(), 5);
      IF queued_job.id IS NULL THEN RAISE EXCEPTION 'Fillout survey enqueue failed'; END IF;
      INSERT INTO fillout_survey_security.pending_enrichment(survey_id, job_id)
      VALUES (survey.id, queued_job.id)
      ON CONFLICT (survey_id) DO UPDATE SET job_id = EXCLUDED.job_id;
      queued := queued + 1;
    END IF;
    stored := stored + 1;
  END LOOP;
  RETURN jsonb_build_object('stored', stored, 'ignored', ignored, 'queued', queued, 'hintMismatches', hint_mismatches);
END;
$record_surveys$;

CREATE OR REPLACE FUNCTION fillout_survey_security.lock_claimed_survey(p_job_id uuid, p_attempt integer)
RETURNS uuid LANGUAGE plpgsql SET search_path = ''
AS $claim_check$
DECLARE
  payload jsonb;
  survey_id uuid;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fillout survey job claim denied'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1252531196, 82373);
  SELECT job.payload INTO payload FROM public.job_queue job
  WHERE job.id = p_job_id AND job.attempts = p_attempt AND p_attempt > 0
    AND job.status = 'running' AND job.task_type = 'fillout_enrich_survey' FOR SHARE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(payload->'surveyId') IS DISTINCT FROM 'string'
    OR NOT pg_catalog.pg_input_is_valid(payload->>'surveyId', 'uuid')
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fillout survey job claim denied'; END IF;

  SELECT pending.survey_id INTO survey_id FROM fillout_survey_security.pending_enrichment pending
  WHERE pending.job_id = p_job_id AND pending.survey_id = (payload->>'surveyId')::uuid;
  RETURN survey_id;
END;
$claim_check$;

CREATE OR REPLACE FUNCTION public.begin_fillout_survey_enrichment(p_job_id uuid, p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $begin_enrichment$
DECLARE
  target_id uuid := fillout_survey_security.lock_claimed_survey(p_job_id, p_attempt);
  survey public.survey_results;
BEGIN
  SELECT s.* INTO survey FROM public.survey_results s WHERE s.id = target_id
    AND s.type IN ('coach','competitor') AND s.fillout_submission_id ~ '^[A-Za-z0-9_-]{1,128}$';
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('outcome', 'skipped'); END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ready', 'audience', survey.type, 'submissionId', survey.fillout_submission_id
  );
END;
$begin_enrichment$;

CREATE OR REPLACE FUNCTION public.complete_fillout_survey_enrichment(
  p_job_id uuid, p_attempt integer, p_submission_time text, p_last_updated_at text, p_questions jsonb, p_claim_token text
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $complete_enrichment$
DECLARE
  target_id uuid := fillout_survey_security.lock_claimed_survey(p_job_id, p_attempt);
  survey public.survey_results;
  certificate public.competitor_certificates;
BEGIN
  SELECT s.* INTO survey FROM public.survey_results s WHERE s.id = target_id
    AND s.type IN ('coach','competitor') AND s.fillout_submission_id ~ '^[A-Za-z0-9_-]{1,128}$'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN 'skipped'; END IF;
  IF (survey.type = 'coach' AND p_claim_token IS NOT NULL) OR NOT
    fillout_survey_security.valid_projection(p_questions, p_submission_time, p_last_updated_at, p_claim_token)
  THEN RAISE EXCEPTION 'Invalid Fillout survey answers'; END IF;

  IF survey.type = 'competitor' AND p_claim_token IS NOT NULL THEN
    SELECT c.* INTO certificate FROM public.competitor_certificates c WHERE c.claim_token = p_claim_token FOR UPDATE;
  END IF;
  DELETE FROM fillout_survey_security.pending_enrichment pending WHERE pending.job_id = p_job_id;
  IF (survey.competitor_certificate_id IS NOT NULL AND p_claim_token IS NOT NULL
      AND (survey.competitor_certificate_id IS DISTINCT FROM certificate.id
        OR survey.competitor_id IS DISTINCT FROM certificate.competitor_id))
    OR fillout_survey_security.is_older_answer(p_last_updated_at, survey.results_jsonb)
  THEN RETURN 'skipped'; END IF;

  IF certificate.id IS NOT NULL AND survey.competitor_certificate_id IS NULL
    AND survey.competitor_id IS NULL AND survey.coach_profile_id IS NULL
  THEN
    UPDATE public.survey_results s SET competitor_id = certificate.competitor_id,
      competitor_certificate_id = certificate.id WHERE s.id = survey.id;
    UPDATE public.competitor_certificates c
    SET survey_completed_at = survey.submitted_at,
      fillout_submission_id = COALESCE(c.fillout_submission_id, survey.fillout_submission_id)
    WHERE c.id = certificate.id AND c.survey_completed_at IS NULL;

    INSERT INTO public.activity_logs(user_id, action, entity_type, entity_id, metadata)
    VALUES (NULL, 'certificate_survey_submitted', 'competitor_certificate', certificate.id,
      pg_catalog.jsonb_build_object(
        'fillout_submission_id', survey.fillout_submission_id, 'fillout_form_id', survey.fillout_form_id,
        'competitor_id', certificate.competitor_id, 'coach_profile_id', NULL
      ));
  END IF;
  IF pg_catalog.jsonb_array_length(p_questions) > 0
    OR COALESCE(pg_catalog.jsonb_array_length(
      CASE WHEN pg_catalog.jsonb_typeof(survey.results_jsonb #> '{submission,questions}') = 'array'
        THEN survey.results_jsonb #> '{submission,questions}' ELSE NULL END
    ), 0) = 0
  THEN
    UPDATE public.survey_results s SET results_jsonb = fillout_survey_security.projection(
      survey.fillout_submission_id, p_submission_time, p_last_updated_at, p_questions, true
    ) WHERE s.id = survey.id;
  END IF;
  RETURN 'completed';
END;
$complete_enrichment$;

COMMENT ON FUNCTION public.record_fillout_surveys(jsonb) IS 'coach-dashboard B3v scoped Fillout surveys';
COMMENT ON FUNCTION public.begin_fillout_survey_enrichment(uuid, integer) IS 'coach-dashboard B3v scoped Fillout surveys';
COMMENT ON FUNCTION public.complete_fillout_survey_enrichment(uuid, integer, text, text, jsonb, text) IS 'coach-dashboard B3v scoped Fillout surveys';
COMMENT ON FUNCTION fillout_survey_security.valid_projection(jsonb, text, text, text) IS 'coach-dashboard B3v scoped Fillout surveys';
COMMENT ON FUNCTION fillout_survey_security.lock_claimed_survey(uuid, integer) IS 'coach-dashboard B3v scoped Fillout surveys';
COMMENT ON FUNCTION fillout_survey_security.projection(text, text, text, jsonb, boolean) IS 'coach-dashboard B3v scoped Fillout surveys';
COMMENT ON FUNCTION fillout_survey_security.is_older_answer(text, jsonb) IS 'coach-dashboard B3v scoped Fillout surveys';
REVOKE ALL ON FUNCTION public.record_fillout_surveys(jsonb),
  public.begin_fillout_survey_enrichment(uuid, integer),
  public.complete_fillout_survey_enrichment(uuid, integer, text, text, jsonb, text),
  fillout_survey_security.valid_projection(jsonb, text, text, text),
  fillout_survey_security.lock_claimed_survey(uuid, integer),
  fillout_survey_security.projection(text, text, text, jsonb, boolean),
  fillout_survey_security.is_older_answer(text, jsonb)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.record_fillout_surveys(jsonb) TO coach_ingress;
GRANT EXECUTE ON FUNCTION public.begin_fillout_survey_enrichment(uuid, integer) TO coach_app;
GRANT EXECUTE ON FUNCTION public.complete_fillout_survey_enrichment(uuid, integer, text, text, jsonb, text) TO coach_app;

DO $acl$
BEGIN
  IF EXISTS (
    SELECT FROM (VALUES
      ('public.record_fillout_surveys(jsonb)'::regprocedure::oid, 'coach_ingress'::regrole::oid),
      ('public.begin_fillout_survey_enrichment(uuid, integer)'::regprocedure::oid, 'coach_app'::regrole::oid),
      ('public.complete_fillout_survey_enrichment(uuid, integer, text, text, jsonb, text)'::regprocedure::oid, 'coach_app'::regrole::oid),
      ('fillout_survey_security.valid_projection(jsonb, text, text, text)'::regprocedure::oid, 'postgres'::regrole::oid),
      ('fillout_survey_security.lock_claimed_survey(uuid, integer)'::regprocedure::oid, 'postgres'::regrole::oid),
      ('fillout_survey_security.projection(text, text, text, jsonb, boolean)'::regprocedure::oid, 'postgres'::regrole::oid),
      ('fillout_survey_security.is_older_answer(text, jsonb)'::regprocedure::oid, 'postgres'::regrole::oid)
    ) expected(routine, role_id)
    JOIN pg_proc p ON p.oid = expected.routine
    CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl
    WHERE p.proowner <> 'postgres'::regrole OR (acl.grantee <> p.proowner
      AND (acl.grantee <> expected.role_id OR acl.privilege_type <> 'EXECUTE' OR acl.is_grantable))
  ) OR EXISTS (
    SELECT FROM (VALUES
      ('public.record_fillout_surveys(jsonb)'::regprocedure, 'coach_ingress'),
      ('public.begin_fillout_survey_enrichment(uuid, integer)'::regprocedure, 'coach_app'),
      ('public.complete_fillout_survey_enrichment(uuid, integer, text, text, jsonb, text)'::regprocedure, 'coach_app')
    ) expected(routine, role_name)
    JOIN pg_proc p ON p.oid = expected.routine
    WHERE NOT p.prosecdef OR NOT has_function_privilege(expected.role_name, p.oid, 'EXECUTE')
  ) OR EXISTS (
    SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n',n.nspowner))) acl
    WHERE n.nspname = 'fillout_survey_security' AND acl.grantee <> n.nspowner
  ) OR EXISTS (
    SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r',c.relowner))) acl
    WHERE c.oid = 'fillout_survey_security.pending_enrichment'::regclass AND acl.grantee <> c.relowner
  ) THEN RAISE EXCEPTION 'Fillout survey ACLs do not match'; END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
