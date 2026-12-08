\set ON_ERROR_STOP on
-- Run only on an isolated replay. Reads the catalog; changes nothing.
DO $test$
DECLARE
  pub pg_publication;
  tables text;
BEGIN
  SELECT * INTO STRICT pub FROM pg_publication WHERE pubname = 'supabase_realtime';
  IF NOT (pub.pubinsert AND pub.pubupdate) THEN
    RAISE EXCEPTION 'supabase_realtime must still publish INSERT and UPDATE';
  END IF;
  IF pub.pubdelete OR pub.pubtruncate THEN
    RAISE EXCEPTION 'supabase_realtime must not publish DELETE or TRUNCATE';
  END IF;
  SELECT string_agg(schemaname || '.' || tablename, ',' ORDER BY tablename) INTO tables
  FROM pg_publication_tables WHERE pubname = 'supabase_realtime';
  IF tables IS DISTINCT FROM 'public.conversation_members,public.messages,public.survey_results' THEN
    RAISE EXCEPTION 'supabase_realtime table list changed: %', tables;
  END IF;
END
$test$;
