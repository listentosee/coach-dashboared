\set ON_ERROR_STOP on
-- Run only on a disposable replay. All fixtures roll back.
BEGIN;

DO $grants$
DECLARE
  recipients constant text := 'public.coach_announcement_recipients';
  targeted constant text := 'public.create_announcement_and_broadcast(text, text, uuid[])';
  denied_role text;
BEGIN
  IF NOT has_table_privilege('coach_admin', recipients, 'INSERT')
    OR NOT has_table_privilege('coach_admin', recipients, 'SELECT')
    OR NOT has_table_privilege('coach_admin', recipients, 'UPDATE')
    OR has_table_privilege('coach_admin', recipients, 'DELETE')
    OR NOT has_table_privilege('coach_app', recipients, 'SELECT')
    OR NOT has_table_privilege('coach_app', recipients, 'UPDATE')
    OR has_table_privilege('coach_app', recipients, 'INSERT')
    OR has_table_privilege('coach_app', recipients, 'DELETE') THEN
    RAISE EXCEPTION 'Unexpected workload grant on coach announcement recipients';
  END IF;

  FOREACH denied_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'coach_student'] LOOP
    IF has_table_privilege(denied_role, recipients, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege(denied_role, recipients, 'SELECT,INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'Unexpected % grant on coach announcement recipients', denied_role;
    END IF;
  END LOOP;

  IF EXISTS (SELECT FROM pg_class c, aclexplode(c.relacl) a
             WHERE c.oid = recipients::regclass AND a.grantee = 0) THEN
    RAISE EXCEPTION 'PUBLIC holds a grant on coach announcement recipients';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = recipients::regclass) THEN
    RAISE EXCEPTION 'RLS is off on coach announcement recipients';
  END IF;

  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'coach_announcement_recipients'
        AND policyname IN (
          'central_admin_insert_coach_announcement_recipients',
          'central_admin_select_coach_announcement_recipients',
          'central_admin_update_coach_announcement_recipients',
          'central_app_select_coach_announcement_recipients',
          'central_app_update_coach_announcement_recipients')) <> 5
    OR EXISTS (SELECT FROM pg_policies
               WHERE schemaname = 'public' AND tablename = 'coach_announcement_recipients'
                 AND roles && ARRAY['public', 'anon', 'authenticated']::name[]) THEN
    RAISE EXCEPTION 'Unexpected policy set on coach announcement recipients';
  END IF;

  IF NOT has_function_privilege('authenticated', targeted, 'EXECUTE')
    OR has_function_privilege('anon', targeted, 'EXECUTE')
    OR has_function_privilege('coach_app', targeted, 'EXECUTE')
    OR has_function_privilege('coach_student', targeted, 'EXECUTE')
    OR EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a
               WHERE p.oid = targeted::regprocedure AND a.grantee = 0) THEN
    RAISE EXCEPTION 'Unexpected EXECUTE grant on the targeted broadcast';
  END IF;

  -- The draft list and detail routes read campaigns with the admin's session.
  IF NOT has_column_privilege('authenticated', 'public.competitor_announcement_campaigns', 'audience', 'SELECT')
    OR NOT has_column_privilege('authenticated', 'public.competitor_announcement_campaigns', 'post_to_inbox', 'SELECT')
    OR NOT has_column_privilege('authenticated', 'public.competitor_announcement_campaigns', 'coach_recipient_ids', 'SELECT')
    OR NOT has_column_privilege('authenticated', 'public.competitor_announcement_campaigns', 'send_email', 'SELECT') THEN
    RAISE EXCEPTION 'The admin session cannot read the new draft columns';
  END IF;

  -- The send and draft routes write campaigns as coach_admin; coach_app keeps its narrow update.
  IF EXISTS (
    SELECT FROM unnest(ARRAY['audience', 'post_to_inbox', 'send_email', 'coach_recipient_ids', 'inbox_conversation_id']) AS c(name)
    WHERE NOT has_column_privilege('coach_admin', 'public.competitor_announcement_campaigns', c.name, 'INSERT')
      OR NOT has_column_privilege('coach_admin', 'public.competitor_announcement_campaigns', c.name, 'UPDATE')
      OR has_column_privilege('coach_app', 'public.competitor_announcement_campaigns', c.name, 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'Campaign column write privileges are wrong';
  END IF;

  IF NOT has_function_privilege('coach_admin', 'public.get_campaign_stats(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'coach_admin lost EXECUTE on get_campaign_stats';
  END IF;
END;
$grants$;

SELECT gen_random_uuid() AS admin_user, gen_random_uuid() AS coach_one,
       gen_random_uuid() AS coach_two, gen_random_uuid() AS disabled_coach \gset
SELECT set_config('mailer_coach_test.admin_user', :'admin_user', true),
       set_config('mailer_coach_test.coach_one', :'coach_one', true),
       set_config('mailer_coach_test.coach_two', :'coach_two', true),
       set_config('mailer_coach_test.disabled_coach', :'disabled_coach', true) \g /dev/null

INSERT INTO auth.users (id, email, invited_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  (:'admin_user', :'admin_user' || '@fixture.invalid', now(), '{"provider":"email"}', '{}'),
  (:'coach_one', :'coach_one' || '@fixture.invalid', now(), '{"provider":"email"}', '{}'),
  (:'coach_two', :'coach_two' || '@fixture.invalid', now(), '{"provider":"email"}', '{}'),
  (:'disabled_coach', :'disabled_coach' || '@fixture.invalid', now(), '{"provider":"email"}', '{}');

UPDATE public.profiles SET role = 'admin' WHERE id = :'admin_user';
UPDATE public.profiles SET disabled_at = now(), is_approved = false WHERE id = :'disabled_coach';

DO $constraints$
DECLARE
  admin_user uuid := current_setting('mailer_coach_test.admin_user')::uuid;
  bad record;
  default_audience text;
BEGIN
  INSERT INTO public.competitor_announcement_campaigns (subject, body_markdown, body_html, created_by)
  VALUES ('Fixture', 'b', '<p>b</p>', admin_user) RETURNING audience INTO default_audience;
  IF default_audience <> 'competitors' THEN
    RAISE EXCEPTION 'Campaign audience does not default to competitors';
  END IF;

  FOR bad IN
    SELECT * FROM (VALUES
      ('competitors', true,  NULL::uuid[], false, NULL::boolean),
      ('competitors', false, ARRAY[admin_user], false, NULL::boolean),
      ('competitors', false, NULL::uuid[], false, true),
      ('coaches',     false, NULL::uuid[], true, true),
      ('staff',       false, NULL::uuid[], false, NULL::boolean)
    ) AS v(audience, post_to_inbox, coach_recipient_ids, post_to_dashboard, send_email)
  LOOP
    BEGIN
      INSERT INTO public.competitor_announcement_campaigns
        (subject, body_markdown, body_html, created_by, audience, post_to_inbox, coach_recipient_ids, post_to_dashboard, send_email)
      VALUES ('Fixture', 'b', '<p>b</p>', admin_user, bad.audience, bad.post_to_inbox, bad.coach_recipient_ids, bad.post_to_dashboard, bad.send_email);
      RAISE EXCEPTION 'Campaign check accepted %', row_to_json(bad);
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
END;
$constraints$;

DO $stats$
DECLARE
  admin_user uuid := current_setting('mailer_coach_test.admin_user')::uuid;
  coach_one uuid := current_setting('mailer_coach_test.coach_one')::uuid;
  coach_two uuid := current_setting('mailer_coach_test.coach_two')::uuid;
  coach_campaign uuid;
  competitor_campaign uuid;
  stats record;
BEGIN
  INSERT INTO public.competitor_announcement_campaigns
    (subject, body_markdown, body_html, created_by, audience, post_to_inbox)
  VALUES ('Fixture', 'b', '<p>b</p>', admin_user, 'coaches', true)
  RETURNING id INTO coach_campaign;
  INSERT INTO public.coach_announcement_recipients (campaign_id, coach_id, email, status)
  VALUES (coach_campaign, coach_one, 'one@fixture.invalid', 'delivered'),
         (coach_campaign, coach_two, 'two@fixture.invalid', 'unconfirmed');

  BEGIN
    INSERT INTO public.coach_announcement_recipients (campaign_id, coach_id, email)
    VALUES (coach_campaign, coach_one, 'one@fixture.invalid');
    RAISE EXCEPTION 'Duplicate coach recipient accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  SELECT * INTO stats FROM public.get_campaign_stats(coach_campaign);
  IF stats.total_recipients <> 2 OR stats.total_delivered <> 1 OR stats.total_unconfirmed <> 1 THEN
    RAISE EXCEPTION 'Coach campaign stats are wrong: %', row_to_json(stats);
  END IF;

  INSERT INTO public.competitor_announcement_campaigns (subject, body_markdown, body_html, created_by)
  VALUES ('Fixture', 'b', '<p>b</p>', admin_user) RETURNING id INTO competitor_campaign;
  -- A stray coach row on a competitor campaign is not counted: stats follow the audience.
  INSERT INTO public.coach_announcement_recipients (campaign_id, coach_id, email)
  VALUES (competitor_campaign, coach_one, 'one@fixture.invalid');
  SELECT * INTO stats FROM public.get_campaign_stats(competitor_campaign);
  IF stats.total_recipients <> 0 THEN
    RAISE EXCEPTION 'Competitor campaign stats counted coach rows';
  END IF;
END;
$stats$;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'admin_user', 'role', 'authenticated')::text, true) \g /dev/null

DO $broadcast$
DECLARE
  admin_user uuid := current_setting('mailer_coach_test.admin_user')::uuid;
  coach_one uuid := current_setting('mailer_coach_test.coach_one')::uuid;
  coach_two uuid := current_setting('mailer_coach_test.coach_two')::uuid;
  disabled_coach uuid := current_setting('mailer_coach_test.disabled_coach')::uuid;
  targeted uuid;
  everyone uuid;
  before_count bigint;
BEGIN
  targeted := public.create_announcement_and_broadcast('Fixture title', 'Fixture body', ARRAY[coach_one, disabled_coach]);
  IF NOT EXISTS (SELECT FROM public.conversation_members WHERE conversation_id = targeted AND user_id = coach_one)
    OR NOT EXISTS (SELECT FROM public.conversation_members WHERE conversation_id = targeted AND user_id = admin_user)
    OR EXISTS (SELECT FROM public.conversation_members
               WHERE conversation_id = targeted AND user_id IN (coach_two, disabled_coach))
    OR (SELECT type FROM public.conversations WHERE id = targeted) <> 'announcement'
    OR (SELECT count(*) FROM public.messages WHERE conversation_id = targeted AND sender_id = admin_user) <> 1 THEN
    RAISE EXCEPTION 'Targeted broadcast membership assertion failed';
  END IF;

  SELECT count(*) INTO before_count FROM public.conversations;
  BEGIN
    PERFORM public.create_announcement_and_broadcast('Fixture title', 'Fixture body', ARRAY[disabled_coach]);
    RAISE EXCEPTION 'Targeted broadcast accepted only disabled recipients';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'No eligible recipients' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.conversations) <> before_count THEN
    RAISE EXCEPTION 'Rejected targeted broadcast left a conversation';
  END IF;

  everyone := public.create_announcement_and_broadcast('Fixture title', 'Fixture body');
  IF (SELECT count(*) FROM public.conversation_members
      WHERE conversation_id = everyone AND user_id IN (coach_one, coach_two, admin_user)) <> 3
    OR EXISTS (SELECT FROM public.conversation_members
               WHERE conversation_id = everyone AND user_id = disabled_coach) THEN
    RAISE EXCEPTION 'Two-argument broadcast changed';
  END IF;
END;
$broadcast$;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'coach_one', 'role', 'authenticated')::text, true) \g /dev/null

DO $forbidden$
BEGIN
  PERFORM public.create_announcement_and_broadcast('t', 'b',
    ARRAY[current_setting('mailer_coach_test.coach_two')::uuid]);
  RAISE EXCEPTION 'A coach ran the targeted broadcast';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Forbidden' THEN RAISE; END IF;
END;
$forbidden$;

SELECT set_config('request.jwt.claims', '{}', true) \g /dev/null
ROLLBACK;
