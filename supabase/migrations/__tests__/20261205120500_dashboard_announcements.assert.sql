-- Disposable only. The fixture changes are rolled back.
BEGIN;
DO $fixture$
DECLARE
  column_name text;
BEGIN
  IF current_user <> 'supabase_admin' OR pg_catalog.shobj_description(
    (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()), 'pg_database'
  ) IS DISTINCT FROM 'codex disposable dashboard announcements fixture' THEN
    RAISE EXCEPTION 'Dashboard announcement assertions require the disposable fixture';
  END IF;

  FOREACH column_name IN ARRAY ARRAY['post_to_dashboard','audience_coach_id','published_at'] LOOP
    IF NOT has_column_privilege('coach_admin', 'public.competitor_announcement_campaigns', column_name, 'INSERT')
      OR NOT has_column_privilege('coach_admin', 'public.competitor_announcement_campaigns', column_name, 'UPDATE')
      OR NOT has_column_privilege('coach_student', 'public.competitor_announcement_campaigns', column_name, 'SELECT')
      OR has_column_privilege('coach_student', 'public.competitor_announcement_campaigns', column_name, 'INSERT,UPDATE,REFERENCES')
      OR has_column_privilege('anon', 'public.competitor_announcement_campaigns', column_name, 'SELECT,INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'Unexpected dashboard announcement grant for %', column_name;
    END IF;
  END LOOP;

  IF has_column_privilege('coach_student', 'public.competitor_announcement_campaigns', 'body_html', 'SELECT')
    OR has_column_privilege('coach_student', 'public.competitor_announcement_campaigns', 'created_by', 'SELECT') THEN
    RAISE EXCEPTION 'Student gained access to email content or publisher identity';
  END IF;
END;
$fixture$;

SELECT gen_random_uuid() AS fixture_actor, gen_random_uuid() AS fixture_coach \gset
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES (:'fixture_actor', :'fixture_actor' || '@example.invalid', '{"provider":"email"}', '{}'),
       (:'fixture_coach', :'fixture_coach' || '@example.invalid', '{"provider":"email"}', '{}');
INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
VALUES (:'fixture_coach', :'fixture_coach' || '@example.invalid', 'Fixture Coach', 'Fixture', 'Coach', 'Fixture school')
ON CONFLICT (id) DO NOTHING;

SET LOCAL ROLE coach_admin;
INSERT INTO public.competitor_announcement_campaigns
  (subject, body_markdown, body_html, created_by, status, post_to_dashboard, audience_coach_id, published_at)
VALUES
  ('task11-public', 'Fixture public', '<p>Fixture</p>', :'fixture_actor', 'sent', true, NULL, now()),
  ('task11-coach', 'Fixture coach', '<p>Fixture</p>', :'fixture_actor', 'pending', true, :'fixture_coach', NULL),
  ('task11-unpublished', 'Fixture unpublished', '<p>Fixture</p>', :'fixture_actor', 'pending', true, NULL, NULL),
  ('task11-draft', 'Fixture draft', '<p>Fixture</p>', :'fixture_actor', 'draft', true, :'fixture_coach', NULL);
INSERT INTO public.competitor_announcement_campaigns
  (subject, body_markdown, body_html, created_by, status)
VALUES
  ('task11-email', 'Fixture email only', '<p>Fixture</p>', :'fixture_actor', 'sent');

UPDATE public.competitor_announcement_campaigns
SET published_at = now(), post_to_dashboard = true, audience_coach_id = :'fixture_coach'
WHERE subject = 'task11-coach';

DO $unpublished$
BEGIN
  BEGIN
    UPDATE public.competitor_announcement_campaigns
    SET published_at = now() WHERE subject = 'task11-draft';
    RAISE EXCEPTION 'The migration allowed a draft to be published';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$unpublished$;

RESET ROLE;
SET LOCAL ROLE coach_student;
DO $student$
BEGIN
  IF (SELECT array_agg(subject ORDER BY subject)
      FROM public.competitor_announcement_campaigns
      WHERE subject LIKE 'task11-%') IS DISTINCT FROM ARRAY['task11-coach', 'task11-public'] THEN
    RAISE EXCEPTION 'The student role did not see exactly the two published dashboard posts';
  END IF;
  IF (SELECT count(*) FROM public.competitor_announcement_campaigns
      WHERE subject LIKE 'task11-%' AND post_to_dashboard AND published_at IS NOT NULL
        AND audience_coach_id IS NULL) <> 1 THEN
    RAISE EXCEPTION 'The student workload could not use the granted audience and publication columns';
  END IF;
END;
$student$;

ROLLBACK;
