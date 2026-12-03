\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine record;
  subject name;
BEGIN
  FOR routine IN SELECT * FROM (VALUES
    ('public.record_fillout_surveys(jsonb)'::regprocedure, 'coach_ingress'),
    ('public.begin_fillout_survey_enrichment(uuid,integer)'::regprocedure, 'coach_app'),
    ('public.complete_fillout_survey_enrichment(uuid,integer,text,text,jsonb,text)'::regprocedure, 'coach_app')
  ) expected(signature, admitted)
  LOOP
    IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = routine.signature
      AND p.proowner = 'postgres'::regrole AND p.prosecdef) THEN
      RAISE EXCEPTION 'Fillout routine owner or security mode differs';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role',
      'coach_ingress','coach_app','coach_admin']::name[] LOOP
      IF has_function_privilege(subject, routine.signature, 'EXECUTE') IS DISTINCT FROM (subject = routine.admitted)
        OR has_function_privilege(subject, routine.signature, 'EXECUTE WITH GRANT OPTION')
        OR has_schema_privilege(subject, 'fillout_survey_security', 'USAGE,CREATE')
        OR has_table_privilege(subject, 'fillout_survey_security.pending_enrichment',
          'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      THEN RAISE EXCEPTION 'Fillout role boundaries differ'; END IF;
    END LOOP;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3v_local_fixture}
\if :b3v_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixtures$
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3v Fillout survey fixture'
  THEN RAISE EXCEPTION 'Fillout behavior requires a marked disposable database'; END IF;
  INSERT INTO auth.users(id) VALUES ('b3b00000-0000-4000-8000-000000000001'), ('b3b00000-0000-4000-8000-000000000002');
  INSERT INTO public.profiles(id,email,role,first_name,last_name,full_name,school_name)
  VALUES ('b3b00000-0000-4000-8000-000000000001','coach@b3v.fixture.invalid','coach','Fixture','Coach','Fixture Coach','Fixture School'),
    ('b3b00000-0000-4000-8000-000000000002','admin@b3v.fixture.invalid','admin','Fixture','Admin','Fixture Admin','Fixture School');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name,grade,gender,race,ethnicity,
    years_competing,level_of_technology,is_18_or_over,email_school,status)
  VALUES ('b3b00000-0000-4000-8000-000000000003','b3b00000-0000-4000-8000-000000000001',
    'Fixture','Competitor','12','fixture','fixture','fixture',1,'pc',true,'student@b3v.fixture.invalid','pending');
  INSERT INTO public.competitor_certificates(id,competitor_id,certificate_year,claim_token)
  VALUES ('b3b00000-0000-4000-8000-000000000004','b3b00000-0000-4000-8000-000000000003',2098,repeat('a',48)),
    ('b3b00000-0000-4000-8000-000000000005','b3b00000-0000-4000-8000-000000000003',2099,repeat('b',48)),
    ('b3b00000-0000-4000-8000-000000000006','b3b00000-0000-4000-8000-000000000003',2100,repeat('z',27));
END;
$fixtures$;

CREATE FUNCTION pg_temp.fillout_entry(id text, audience text, hint text, claim text, answer text,
  delivered_at text DEFAULT '2026-12-02T17:00:00.000Z')
RETURNS jsonb LANGUAGE sql AS $entry$
  SELECT jsonb_build_object('submission_id', id, 'audience', audience, 'hint', hint, 'claim_token', claim,
    'form_id', NULL, 'submission_time', delivered_at, 'last_updated_at', delivered_at,
    'questions', CASE WHEN answer IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(
      jsonb_build_object('id','q1','name','Feedback','type','LongAnswer','value',answer)) END)
$entry$;

CREATE FUNCTION pg_temp.fail_fillout_enqueue()
RETURNS trigger LANGUAGE plpgsql AS $failure$
BEGIN
  IF current_setting('coach_b3v.reject_enqueue',true) = 'yes' AND NEW.task_type = 'fillout_enrich_survey' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Synthetic Fillout enqueue failure';
  END IF;
  RETURN NEW;
END;
$failure$;
CREATE TRIGGER b3v_fail_enqueue BEFORE INSERT ON public.job_queue FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_fillout_enqueue();

SET LOCAL ROLE coach_ingress;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.record_fillout_surveys('[]');
    RAISE EXCEPTION 'A direct role context admitted a survey';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_ingress;
DO $admission$
DECLARE
  coach constant text := 'b3b00000-0000-4000-8000-000000000001';
  admin constant text := 'b3b00000-0000-4000-8000-000000000002';
  result jsonb;
BEGIN
  result := public.record_fillout_surveys(jsonb_build_array(
    pg_temp.fillout_entry('b3v-first','competitor',admin,repeat('a',48),'first'),
    pg_temp.fillout_entry('b3v-second','competitor',NULL,repeat('a',48),'second','2026-12-02T19:00:00.000Z'),
    pg_temp.fillout_entry('b3v-late','competitor',admin,NULL,NULL),
    pg_temp.fillout_entry('b3v-exhausted','competitor',NULL,repeat('b',48),NULL),
    pg_temp.fillout_entry('b3v-edit','coach',coach,NULL,NULL),
    pg_temp.fillout_entry('b3v-unbound','coach',admin,NULL,'unbound')
  ));
  IF result <> '{"stored":6,"ignored":0,"queued":3,"hintMismatches":1}'::jsonb
  THEN RAISE EXCEPTION 'Fillout admission differs: %', result; END IF;

  result := public.record_fillout_surveys(jsonb_build_array(
    pg_temp.fillout_entry('b3v-edit','coach',coach,NULL,NULL),
    pg_temp.fillout_entry('b3v-first','competitor',NULL,repeat('a',48),'edited','2026-12-02T18:00:00.000Z'),
    pg_temp.fillout_entry('b3v-first','coach',coach,NULL,'wrong audience'),
    pg_temp.fillout_entry('b3v-first','competitor',NULL,repeat('b',48),'wrong certificate'),
    pg_temp.fillout_entry('b3v-first','competitor',NULL,repeat('a',48),'stale answers'),
    pg_temp.fillout_entry('b3v-leak','competitor',NULL,repeat('a',48),repeat('a',48))
  ));
  IF result <> '{"stored":2,"ignored":4,"queued":0,"hintMismatches":0}'::jsonb
  THEN RAISE EXCEPTION 'Fillout duplicate and binding results differ: %', result; END IF;

  PERFORM set_config('coach_b3v.reject_enqueue','yes',true);
  BEGIN
    PERFORM public.record_fillout_surveys(jsonb_build_array(
      pg_temp.fillout_entry('b3v-rollback','competitor',NULL,repeat('z',27),NULL)
    ));
    RAISE EXCEPTION 'Fillout transaction did not propagate fixture failure';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'Synthetic Fillout enqueue failure' THEN RAISE; END IF;
  END;
  PERFORM set_config('coach_b3v.reject_enqueue','no',true);
END;
$admission$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $verify_admission$
BEGIN
  IF EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id IN ('b3v-rollback','b3v-leak'))
    OR EXISTS (SELECT FROM public.activity_logs WHERE metadata->>'fillout_submission_id' IN ('b3v-rollback','b3v-leak'))
    OR EXISTS (SELECT FROM public.competitor_certificates WHERE certificate_year = 2100 AND survey_completed_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Fillout partial state survived a rejected admission'; END IF;
  IF NOT EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id = 'b3v-first'
    AND competitor_id = 'b3b00000-0000-4000-8000-000000000003'
    AND competitor_certificate_id = 'b3b00000-0000-4000-8000-000000000004'
    AND submitted_at = '2026-12-02T17:00:00Z' AND results_jsonb #>> '{submission,questions,0,value}' = 'edited')
    OR NOT EXISTS (SELECT FROM public.competitor_certificates WHERE certificate_year = 2098
      AND fillout_submission_id = 'b3v-first' AND survey_completed_at = '2026-12-02T17:00:00Z')
    OR NOT EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id = 'b3v-second'
      AND competitor_certificate_id = 'b3b00000-0000-4000-8000-000000000004')
    OR NOT EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id = 'b3v-edit'
      AND coach_profile_id = 'b3b00000-0000-4000-8000-000000000001')
    OR EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id IN ('b3v-unbound','b3v-late')
      AND (coach_profile_id IS NOT NULL OR competitor_id IS NOT NULL OR competitor_certificate_id IS NOT NULL))
    OR (SELECT count(*) FROM public.activity_logs WHERE user_id IS NULL
      AND metadata->>'fillout_submission_id' = 'b3v-first' AND metadata->>'competitor_id' =
        'b3b00000-0000-4000-8000-000000000003') <> 1
    OR (SELECT count(*) FROM public.activity_logs WHERE metadata->>'fillout_submission_id' = 'b3v-late') <> 1
    OR NOT EXISTS (SELECT FROM public.activity_logs WHERE metadata->>'fillout_submission_id' = 'b3v-late'
      AND user_id IS NULL AND entity_id IS NULL AND metadata->'competitor_id' = 'null'::jsonb)
  THEN RAISE EXCEPTION 'Fillout bindings, first timestamps or audit differ'; END IF;
  IF (SELECT count(*) FROM public.job_queue WHERE task_type = 'fillout_enrich_survey'
    AND max_attempts = 5 AND status = 'pending') <> 3
  THEN RAISE EXCEPTION 'Fillout jobs did not deduplicate or carry five attempts'; END IF;

  UPDATE public.job_queue j SET status = 'running', attempts = CASE WHEN s.fillout_submission_id = 'b3v-exhausted' THEN 5 ELSE 2 END
  FROM public.survey_results s WHERE j.task_type = 'fillout_enrich_survey' AND j.payload->>'surveyId' = s.id::text;
  PERFORM set_config('coach_b3v.late_job', (SELECT j.id::text FROM public.job_queue j JOIN public.survey_results s
    ON s.id::text = j.payload->>'surveyId' WHERE s.fillout_submission_id = 'b3v-late'),true);
  PERFORM set_config('coach_b3v.edit_job', (SELECT j.id::text FROM public.job_queue j JOIN public.survey_results s
    ON s.id::text = j.payload->>'surveyId' WHERE s.fillout_submission_id = 'b3v-edit'),true);
  PERFORM set_config('coach_b3v.exhausted_job', (SELECT j.id::text FROM public.job_queue j JOIN public.survey_results s
    ON s.id::text = j.payload->>'surveyId' WHERE s.fillout_submission_id = 'b3v-exhausted'),true);
END;
$verify_admission$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_ingress;
SELECT public.record_fillout_surveys(jsonb_build_array(pg_temp.fillout_entry('b3v-edit','coach',
  'b3b00000-0000-4000-8000-000000000001',NULL,'inline wins','2026-12-02T19:00:00.000Z')));

SET LOCAL ROLE coach_app;
DO $worker$
DECLARE
  late_job uuid := current_setting('coach_b3v.late_job')::uuid;
  edit_job uuid := current_setting('coach_b3v.edit_job')::uuid;
  exhausted_job uuid := current_setting('coach_b3v.exhausted_job')::uuid;
  answers constant jsonb := '[{"id":"q1","name":"Feedback","type":"LongAnswer","value":"from provider"}]';
BEGIN
  BEGIN
    PERFORM public.begin_fillout_survey_enrichment(late_job,1);
    RAISE EXCEPTION 'Stale Fillout attempt passed';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.complete_fillout_survey_enrichment(late_job,1,NULL,NULL,answers,repeat('z',27));
    RAISE EXCEPTION 'Stale Fillout attempt could write answers';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF public.begin_fillout_survey_enrichment(late_job,2) <> '{"outcome":"ready","audience":"competitor","submissionId":"b3v-late"}'::jsonb
    OR public.begin_fillout_survey_enrichment(edit_job,2) <> '{"outcome":"skipped"}'::jsonb
    OR public.complete_fillout_survey_enrichment(edit_job,2,NULL,NULL,answers,NULL) <> 'skipped'
  THEN RAISE EXCEPTION 'Fillout worker admission or supersession differs'; END IF;
  IF public.complete_fillout_survey_enrichment(late_job,2,NULL,NULL,answers,repeat('z',27)) <> 'completed'
    OR public.complete_fillout_survey_enrichment(late_job,2,NULL,NULL,answers,repeat('z',27)) <> 'skipped'
  THEN RAISE EXCEPTION 'Fillout completion is not safely replayable'; END IF;
  IF (public.job_worker_fail(exhausted_job,5,'Fillout survey enrichment failed',60000)).status <> 'failed'
  THEN RAISE EXCEPTION 'Fillout exhausted job was retried'; END IF;
END;
$worker$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $verify_completion$
BEGIN
  IF NOT EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id = 'b3v-late'
    AND competitor_certificate_id = 'b3b00000-0000-4000-8000-000000000006'
    AND competitor_id = 'b3b00000-0000-4000-8000-000000000003'
    AND results_jsonb #>> '{submission,questions,0,value}' = 'from provider'
    AND results_jsonb->'enriched_from_api' = 'true'::jsonb)
    OR NOT EXISTS (SELECT FROM public.competitor_certificates WHERE certificate_year = 2100
      AND fillout_submission_id = 'b3v-late' AND survey_completed_at = '2026-12-02T17:00:00Z')
    OR (SELECT count(*) FROM public.activity_logs WHERE metadata->>'fillout_submission_id' = 'b3v-late') <> 2
    OR (SELECT count(*) FROM public.activity_logs WHERE metadata->>'fillout_submission_id' = 'b3v-late'
      AND entity_id IS NULL AND user_id IS NULL AND metadata->'competitor_id' = 'null'::jsonb) <> 1
    OR NOT EXISTS (SELECT FROM public.activity_logs WHERE action = 'certificate_survey_submitted'
      AND entity_type = 'competitor_certificate' AND user_id IS NULL
      AND entity_id = 'b3b00000-0000-4000-8000-000000000006' AND metadata = '{
        "fillout_submission_id":"b3v-late","fillout_form_id":null,
        "competitor_id":"b3b00000-0000-4000-8000-000000000003","coach_profile_id":null
      }'::jsonb)
    OR NOT EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id = 'b3v-edit'
      AND results_jsonb #>> '{submission,questions,0,value}' = 'inline wins')
    OR NOT EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id = 'b3v-exhausted'
      AND results_jsonb #> '{submission,questions}' = '[]'::jsonb)
    OR NOT EXISTS (SELECT FROM public.competitor_certificates WHERE certificate_year = 2099
      AND fillout_submission_id = 'b3v-exhausted' AND survey_completed_at IS NOT NULL)
    OR EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id LIKE 'b3v-%'
      AND (results_jsonb ?| ARRAY['url_parameters','raw_payload'] OR results_jsonb->'submission' ? 'urlParameters'
        OR strpos(results_jsonb::text, repeat('z',27)) > 0))
  THEN RAISE EXCEPTION 'Fillout completion, exhaustion, or stored projection differs'; END IF;
END;
$verify_completion$;
ROLLBACK;
\endif
\endif
