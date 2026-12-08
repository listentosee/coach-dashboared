\set ON_ERROR_STOP on
-- Run only on an isolated replay. All fixtures roll back.
BEGIN;

SELECT gen_random_uuid() AS admin \gset
INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES (:'admin', :'admin' || '@fixture.invalid', now(), '{"provider":"email"}', '{}');
INSERT INTO public.competitor_announcement_campaigns (subject, body_markdown, body_html, created_by, status)
VALUES ('Fixture', 'Fixture', '<p>Fixture</p>', :'admin', 'pending');

DO $test$
DECLARE
  denied text;
  changed integer;
BEGIN
  IF has_table_privilege('coach_app', 'public.competitor_announcement_campaigns', 'UPDATE') THEN
    RAISE EXCEPTION 'coach_app still holds table-level UPDATE';
  END IF;
  IF NOT has_table_privilege('coach_app', 'public.competitor_announcement_campaigns', 'SELECT') THEN
    RAISE EXCEPTION 'coach_app lost SELECT';
  END IF;
  IF NOT has_table_privilege('coach_admin', 'public.competitor_announcement_campaigns', 'UPDATE') THEN
    RAISE EXCEPTION 'coach_admin lost table-level UPDATE';
  END IF;

  SET LOCAL ROLE coach_app;

  -- The worker's own writes still succeed.
  UPDATE public.competitor_announcement_campaigns SET status = 'sending' WHERE subject = 'Fixture';
  UPDATE public.competitor_announcement_campaigns
  SET status = 'sent', completed_at = now() WHERE subject = 'Fixture' AND status = 'sending';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> 1 THEN
    RAISE EXCEPTION 'coach_app could not move a campaign through its send states';
  END IF;

  -- Every other column is closed, the dashboard publishing columns included.
  FOREACH denied IN ARRAY ARRAY[
    'post_to_dashboard = true', 'audience_coach_id = NULL', 'published_at = now()',
    'subject = ''x''', 'body_markdown = ''x''', 'body_html = ''x''',
    'created_by = created_by', 'created_at = now()', 'id = gen_random_uuid()'
  ] LOOP
    BEGIN
      EXECUTE 'UPDATE public.competitor_announcement_campaigns SET ' || denied || ' WHERE subject = ''Fixture''';
      RAISE EXCEPTION 'coach_app updated a closed column: %', denied;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  RESET ROLE;
END
$test$;

ROLLBACK;
