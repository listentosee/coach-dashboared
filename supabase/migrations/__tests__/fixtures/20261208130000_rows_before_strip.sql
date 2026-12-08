-- Synthetic rows in the shapes the clean-up migration targets. The replay
-- script loads this, the migration and its assertion in one rolled-back transaction.
INSERT INTO public.activity_logs (action, entity_type, metadata) VALUES
  ('data_disclosed_game_platform', 'coach',
   '{"disclosure_type":"coach_registration","metactf_status":"fixture","payload":{"email":"fixture@fixture.invalid","role":"coach"}}'),
  ('fixture_other_action', 'coach', '{"payload":{"kept":true}}');

INSERT INTO student_archive.snapshots (snapshot_id, season_label)
VALUES ('00000000-0000-4000-8000-000000000130', 'fixture-strip-season');

INSERT INTO public.survey_results (type, fillout_submission_id, results_jsonb) VALUES
  ('coach', 'fixture-strip-live',
   '{"enriched_from_api":false,"url_parameters":{"claim_token":"fixture-claim"},"raw_payload":{"urlParameters":[{"name":"claim_token","value":"fixture-claim"}]},"submission":{"questions":[{"name":"q","value":"a"}],"urlParameters":[{"name":"claim_token","value":"fixture-claim"}]}}'),
  ('coach', 'fixture-strip-clean', '{"enriched_from_api":true,"submission":{"questions":[{"name":"q","value":"a"}]}}');

INSERT INTO student_archive.survey_results
  (id, type, fillout_submission_id, submitted_at, results_jsonb, created_at, snapshot_id, season_label)
VALUES (gen_random_uuid(), 'competitor', 'fixture-strip-archive', now(),
   '{"url_parameters":{"claim_token":"fixture-claim"},"raw_payload":{"x":"fixture-claim"},"submission":{"questions":[{"name":"q","value":"a"}],"urlParameters":[{"name":"claim_token","value":"fixture-claim"}]}}',
   now(), '00000000-0000-4000-8000-000000000130', 'fixture-strip-season');
