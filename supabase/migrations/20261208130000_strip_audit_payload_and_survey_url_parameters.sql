-- FERPA clean-up of stored rows (post-lockdown items 18 and 20).
-- Both statements are idempotent: a second run matches no rows.

-- Coach registration disclosure rows written from 2025-10 to 2026-11 repeat
-- the registration fields under metadata.payload. No current code writes it.
UPDATE public.activity_logs
SET metadata = metadata - 'payload'
WHERE action LIKE 'data\_disclosed\_%' AND metadata ? 'payload';

-- Survey rows keep the answers only. URL parameters carry the certificate
-- claim token, and the raw provider payload repeats them.
UPDATE public.survey_results
SET results_jsonb = (results_jsonb - 'url_parameters' - 'raw_payload') #- '{submission,urlParameters}'
WHERE results_jsonb ?| ARRAY['url_parameters', 'raw_payload']
   OR results_jsonb -> 'submission' ? 'urlParameters';

UPDATE student_archive.survey_results
SET results_jsonb = (results_jsonb - 'url_parameters' - 'raw_payload') #- '{submission,urlParameters}'
WHERE results_jsonb ?| ARRAY['url_parameters', 'raw_payload']
   OR results_jsonb -> 'submission' ? 'urlParameters';
