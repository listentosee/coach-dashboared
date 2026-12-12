\set ON_ERROR_STOP on
-- Run only on an isolated replay. The fixture rows are rolled back.
BEGIN;
DO $grants$
BEGIN
  IF has_table_privilege('anon', 'public.competitor_announcement_views', 'SELECT,INSERT,UPDATE,DELETE')
    OR has_any_column_privilege('anon', 'public.competitor_announcement_views', 'SELECT,INSERT,UPDATE')
    OR has_table_privilege('authenticated', 'public.competitor_announcement_views', 'DELETE')
    OR has_any_column_privilege('authenticated', 'public.competitor_announcement_views', 'SELECT,INSERT,UPDATE')
    OR has_any_column_privilege('service_role', 'public.competitor_announcement_views', 'SELECT,INSERT,UPDATE')
    OR has_any_column_privilege('coach_app', 'public.competitor_announcement_views', 'SELECT,INSERT,UPDATE')
    OR has_any_column_privilege('coach_admin', 'public.competitor_announcement_views', 'INSERT,UPDATE')
    OR has_any_column_privilege('coach_student', 'public.competitor_announcement_views', 'UPDATE')
    OR has_table_privilege('coach_student', 'public.competitor_announcement_views', 'DELETE')
    OR has_column_privilege('coach_student', 'public.competitor_announcement_views', 'first_seen_at', 'SELECT,INSERT')
    OR has_column_privilege('coach_admin', 'public.competitor_announcement_views', 'first_seen_at', 'SELECT') THEN
    RAISE EXCEPTION 'Unexpected announcement view grant';
  END IF;
  IF NOT has_function_privilege('coach_admin', 'public.get_dashboard_announcement_stats(uuid[])', 'EXECUTE')
    OR has_function_privilege('anon', 'public.get_dashboard_announcement_stats(uuid[])', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.get_dashboard_announcement_stats(uuid[])', 'EXECUTE')
    OR has_function_privilege('coach_app', 'public.get_dashboard_announcement_stats(uuid[])', 'EXECUTE')
    OR has_function_privilege('coach_student', 'public.get_dashboard_announcement_stats(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected announcement stats grant';
  END IF;
END;
$grants$;

INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
SELECT id::uuid, id || '@example.invalid', '{"provider":"email"}', '{}'
FROM unnest(ARRAY['a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002']) AS id;
INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
SELECT id::uuid, id || '@example.invalid', 'Fixture Coach', 'Fixture', 'Coach', 'Fixture school'
FROM unnest(ARRAY['a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002']) AS id
ON CONFLICT (id) DO NOTHING;

-- Skip unrelated triggers while the fixture state is set.
SET LOCAL session_replication_role = replica;
UPDATE public.profiles SET is_approved = true
WHERE id IN ('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002');
-- Students 1-2: coach 1 with accounts. 3: no account. 4: inactive. 5: coach 2 with an account. 6: pending.
INSERT INTO public.competitors (id, coach_id, first_name, last_name, is_18_or_over, is_active, auth_user_id, status)
SELECT ('b0000000-0000-4000-8000-00000000000' || n)::uuid,
  (CASE WHEN n = 5 THEN 'a0000000-0000-4000-8000-000000000002' ELSE 'a0000000-0000-4000-8000-000000000001' END)::uuid,
  'Fixture', 'Student', true, n <> 4, CASE WHEN n = 3 THEN NULL ELSE gen_random_uuid() END,
  CASE WHEN n = 6 THEN 'pending' ELSE 'profile' END
FROM generate_series(1, 6) AS n;
SET LOCAL session_replication_role = origin;

INSERT INTO public.competitor_announcement_campaigns
  (id, subject, body_markdown, body_html, created_by, status, post_to_dashboard, audience_coach_id, published_at)
VALUES
  ('c0000000-0000-4000-8000-000000000001', 'coach 1', 'x', 'x', 'a0000000-0000-4000-8000-000000000001', 'sent', true, 'a0000000-0000-4000-8000-000000000001', now()),
  ('c0000000-0000-4000-8000-000000000002', 'everyone', 'x', 'x', 'a0000000-0000-4000-8000-000000000001', 'sent', true, NULL, now()),
  ('c0000000-0000-4000-8000-000000000003', 'email only', 'x', 'x', 'a0000000-0000-4000-8000-000000000001', 'sent', false, NULL, NULL);

SET LOCAL ROLE coach_student;
-- Repeats are ignored: the second statement must not fail or add a row.
INSERT INTO public.competitor_announcement_views (campaign_id, competitor_id)
VALUES ('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001')
ON CONFLICT (campaign_id, competitor_id) DO NOTHING;
INSERT INTO public.competitor_announcement_views (campaign_id, competitor_id)
VALUES ('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001')
ON CONFLICT (campaign_id, competitor_id) DO NOTHING;
DO $refused$
BEGIN
  BEGIN
    INSERT INTO public.competitor_announcement_views (campaign_id, competitor_id)
    VALUES ('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000005');
    RAISE EXCEPTION 'Recorded a view of another coach''s post';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.competitor_announcement_views (campaign_id, competitor_id)
    VALUES ('c0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000001');
    RAISE EXCEPTION 'Recorded a view of an email-only campaign';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$refused$;

RESET ROLE;
SET LOCAL ROLE coach_admin;
DO $stats$
DECLARE
  totals text;
BEGIN
  SELECT string_agg(right(campaign_id::text, 1) || ':' || total_seen || '/' || total_students, ' ' ORDER BY campaign_id)
  INTO totals FROM public.get_dashboard_announcement_stats(ARRAY[
    'c0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002',
    'c0000000-0000-4000-8000-000000000003']::uuid[]);
  IF totals IS DISTINCT FROM '1:1/2 2:0/3' THEN
    RAISE EXCEPTION 'Unexpected dashboard totals: %', totals;
  END IF;
END;
$stats$;

-- A student who saw the post still counts after deactivation, and the row leaves with the student.
RESET ROLE;
UPDATE public.competitors SET is_active = false WHERE id = 'b0000000-0000-4000-8000-000000000001';
DO $after$
DECLARE
  totals text;
BEGIN
  SELECT total_seen || '/' || total_students INTO totals
  FROM public.get_dashboard_announcement_stats(ARRAY['c0000000-0000-4000-8000-000000000001']::uuid[]);
  IF totals IS DISTINCT FROM '1/2' THEN RAISE EXCEPTION 'Deactivation changed the totals: %', totals; END IF;

  -- Students of an unapproved coach cannot open posts: only the earlier viewer remains.
  SET LOCAL session_replication_role = replica;
  UPDATE public.profiles SET is_approved = false WHERE id = 'a0000000-0000-4000-8000-000000000001';
  SET LOCAL session_replication_role = origin;
  SELECT total_seen || '/' || total_students INTO totals
  FROM public.get_dashboard_announcement_stats(ARRAY['c0000000-0000-4000-8000-000000000001']::uuid[]);
  IF totals IS DISTINCT FROM '1/1' THEN RAISE EXCEPTION 'Unapproved coach students were counted: %', totals; END IF;

  DELETE FROM public.competitors WHERE id = 'b0000000-0000-4000-8000-000000000001';
  IF EXISTS (SELECT FROM public.competitor_announcement_views) THEN
    RAISE EXCEPTION 'A view outlived its student';
  END IF;
END;
$after$;
ROLLBACK;
