-- Runs after fixtures/20261208130000_rows_before_strip.sql and the migration,
-- inside the transaction the replay script opens and rolls back.
DO $test$
DECLARE
  leaked integer;
BEGIN
  IF EXISTS (SELECT FROM public.activity_logs WHERE action LIKE 'data\_disclosed\_%' AND metadata ? 'payload') THEN
    RAISE EXCEPTION 'A disclosure row kept its payload';
  END IF;
  IF NOT EXISTS (SELECT FROM public.activity_logs WHERE action = 'data_disclosed_game_platform'
      AND metadata = '{"disclosure_type":"coach_registration","metactf_status":"fixture"}') THEN
    RAISE EXCEPTION 'The disclosure row lost keys other than payload';
  END IF;
  IF NOT EXISTS (SELECT FROM public.activity_logs WHERE action = 'fixture_other_action' AND metadata ? 'payload') THEN
    RAISE EXCEPTION 'A row outside the disclosure actions was changed';
  END IF;

  SELECT count(*) INTO leaked FROM (
    SELECT results_jsonb FROM public.survey_results
    UNION ALL SELECT results_jsonb FROM student_archive.survey_results
  ) rows WHERE results_jsonb::text LIKE '%fixture-claim%'
     OR results_jsonb ?| ARRAY['url_parameters', 'raw_payload']
     OR results_jsonb -> 'submission' ? 'urlParameters';
  IF leaked <> 0 THEN RAISE EXCEPTION '% survey rows kept URL parameters or the raw payload', leaked; END IF;

  IF (SELECT count(*) FROM (
    SELECT results_jsonb FROM public.survey_results WHERE fillout_submission_id LIKE 'fixture-strip-%'
    UNION ALL SELECT results_jsonb FROM student_archive.survey_results WHERE fillout_submission_id LIKE 'fixture-strip-%'
  ) rows WHERE jsonb_array_length(results_jsonb #> '{submission,questions}') = 1) <> 3 THEN
    RAISE EXCEPTION 'A survey row lost its answers';
  END IF;
  IF NOT EXISTS (SELECT FROM public.survey_results WHERE fillout_submission_id = 'fixture-strip-live'
      AND results_jsonb = '{"enriched_from_api":false,"submission":{"questions":[{"name":"q","value":"a"}]}}') THEN
    RAISE EXCEPTION 'The stripped survey row has an unexpected shape';
  END IF;
END;
$test$;
