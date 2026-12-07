\set ON_ERROR_STOP on
-- Run only on a disposable replay. All fixtures roll back.
BEGIN;

SELECT gen_random_uuid() AS enabled_coach, gen_random_uuid() AS disabled_coach,
       gen_random_uuid() AS admin_user \gset
SELECT set_config('disabled_coach_test.enabled_coach', :'enabled_coach', true),
       set_config('disabled_coach_test.disabled_coach', :'disabled_coach', true),
       set_config('disabled_coach_test.admin_user', :'admin_user', true) \g /dev/null

INSERT INTO auth.users (id, email, invited_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  (:'enabled_coach', :'enabled_coach' || '@fixture.invalid', now(), '{"provider":"email"}', '{}'),
  (:'disabled_coach', :'disabled_coach' || '@fixture.invalid', now(), '{"provider":"email"}', '{}'),
  (:'admin_user', :'admin_user' || '@fixture.invalid', now(), '{"provider":"email"}', '{}');

UPDATE public.profiles SET role = 'admin' WHERE id = :'admin_user';
UPDATE public.profiles SET disabled_at = now(), is_approved = false WHERE id = :'disabled_coach';

SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'admin_user', 'role', 'authenticated')::text, true) \g /dev/null

DO $test$
DECLARE
  enabled_coach uuid := current_setting('disabled_coach_test.enabled_coach')::uuid;
  disabled_coach uuid := current_setting('disabled_coach_test.disabled_coach')::uuid;
  admin_user uuid := current_setting('disabled_coach_test.admin_user')::uuid;
  broadcast_id uuid;
  digest_conversation uuid;
BEGIN
  FOREACH broadcast_id IN ARRAY ARRAY[
    public.create_announcement_and_broadcast('Fixture title', 'Fixture body'),
    public.create_announcement_and_broadcast('Fixture body')
  ] LOOP
    IF (SELECT count(*) FROM public.conversation_members
        WHERE conversation_id = broadcast_id AND user_id IN (enabled_coach, admin_user)) <> 2
       OR EXISTS (SELECT FROM public.conversation_members
                  WHERE conversation_id = broadcast_id AND user_id = disabled_coach) THEN
      RAISE EXCEPTION 'Broadcast member assertion failed';
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM public.list_users_minimal() WHERE id IN (enabled_coach, admin_user)) <> 2
     OR EXISTS (SELECT FROM public.list_users_minimal() WHERE id = disabled_coach)
     OR NOT EXISTS (SELECT FROM public.list_coaches_minimal() WHERE id = enabled_coach)
     OR EXISTS (SELECT FROM public.list_coaches_minimal() WHERE id = disabled_coach) THEN
    RAISE EXCEPTION 'Messaging lists returned the wrong fixture members';
  END IF;

  INSERT INTO public.conversations (type, title, created_by)
  VALUES ('group', 'Digest fixture', admin_user) RETURNING id INTO digest_conversation;
  INSERT INTO public.conversation_members (conversation_id, user_id)
  VALUES (digest_conversation, enabled_coach), (digest_conversation, disabled_coach);
  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES (digest_conversation, admin_user, 'Unread fixture');

  SET LOCAL ROLE coach_app;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_app"}', true);
  IF (SELECT count(*) FROM public.fetch_unread_alert_candidates(1440, NULL, true, ARRAY['coach'])
      WHERE coach_id = enabled_coach) <> 1
     OR EXISTS (SELECT FROM public.fetch_unread_alert_candidates(1440, NULL, true, ARRAY['coach'])
                WHERE coach_id = disabled_coach) THEN
    RAISE EXCEPTION 'Unread digest selected the wrong fixture coaches';
  END IF;
  RESET ROLE;

  INSERT INTO public.conversations (type, title, created_by)
  VALUES ('dm', 'Existing DM fixture', enabled_coach) RETURNING id INTO digest_conversation;
  INSERT INTO public.conversation_members (conversation_id, user_id)
  VALUES (digest_conversation, enabled_coach), (digest_conversation, disabled_coach);
END;
$test$;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'enabled_coach', 'role', 'authenticated')::text, true) \g /dev/null

DO $test$
DECLARE
  enabled_coach uuid := current_setting('disabled_coach_test.enabled_coach')::uuid;
  disabled_coach uuid := current_setting('disabled_coach_test.disabled_coach')::uuid;
  admin_user uuid := current_setting('disabled_coach_test.admin_user')::uuid;
  initial_count bigint := (SELECT count(*) FROM public.conversations);
  admin_dm uuid;
BEGIN
  BEGIN
    PERFORM public.create_dm_conversation(disabled_coach);
    RAISE EXCEPTION 'Created a DM with a disabled recipient';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Recipient unavailable' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.create_or_get_dm(disabled_coach);
    RAISE EXCEPTION 'Looked up a DM with a disabled recipient';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Recipient unavailable' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.create_group_conversation(ARRAY[enabled_coach, admin_user, disabled_coach]);
    RAISE EXCEPTION 'Created a group with a disabled recipient';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Recipient unavailable' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.conversations) <> initial_count THEN
    RAISE EXCEPTION 'A rejected messaging request left a conversation behind';
  END IF;

  admin_dm := public.create_dm_conversation(admin_user);
  IF admin_dm IS NULL
     OR public.create_or_get_dm(admin_user) IS DISTINCT FROM admin_dm
     OR public.create_group_conversation(ARRAY[enabled_coach, admin_user]) IS NULL THEN
    RAISE EXCEPTION 'An enabled coach could not message an admin';
  END IF;
END;
$test$;

SELECT set_config('request.jwt.claims', '{}', true) \g /dev/null
DO $test$
DECLARE
  enabled_coach uuid := current_setting('disabled_coach_test.enabled_coach')::uuid;
  disabled_coach uuid := current_setting('disabled_coach_test.disabled_coach')::uuid;
  competitor_id uuid;
  team_id uuid;
  api_role name;
BEGIN
  INSERT INTO public.competitors (coach_id, first_name, last_name)
  VALUES (enabled_coach, 'Fixture', 'Competitor') RETURNING id INTO competitor_id;

  BEGIN
    UPDATE public.profiles SET disabled_at = now(), is_approved = false WHERE id = enabled_coach;
    RAISE EXCEPTION 'Disabled a coach with a competitor';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO public.teams (coach_id, name)
  VALUES (enabled_coach, 'Fixture team') RETURNING id INTO team_id;

  BEGIN
    INSERT INTO public.competitors (coach_id, first_name, last_name)
    VALUES (disabled_coach, 'Fixture', 'Competitor');
    RAISE EXCEPTION 'Inserted a competitor for a disabled coach';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.teams (coach_id, name) VALUES (disabled_coach, 'Fixture team');
    RAISE EXCEPTION 'Inserted a team for a disabled coach';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.competitors SET coach_id = disabled_coach WHERE id = competitor_id;
    RAISE EXCEPTION 'Reassigned a competitor to a disabled coach';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.teams SET coach_id = disabled_coach WHERE id = team_id;
    RAISE EXCEPTION 'Reassigned a team to a disabled coach';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE public.competitors SET coach_id = enabled_coach WHERE id = competitor_id;
  UPDATE public.teams SET coach_id = enabled_coach WHERE id = team_id;
  DELETE FROM public.competitors WHERE id = competitor_id;

  BEGIN
    UPDATE public.profiles SET disabled_at = now(), is_approved = false WHERE id = enabled_coach;
    RAISE EXCEPTION 'Disabled a coach with only a team';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  DELETE FROM public.teams WHERE id = team_id;
  UPDATE public.profiles SET disabled_at = now(), is_approved = false WHERE id = enabled_coach;
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = enabled_coach AND disabled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Could not disable a coach with an empty roster';
  END IF;

  UPDATE public.profiles SET disabled_at = NULL WHERE id = disabled_coach;
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = disabled_coach AND disabled_at IS NULL) THEN
    RAISE EXCEPTION 'Could not re-enable a coach';
  END IF;

  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'coach_app', 'coach_admin']::name[] LOOP
    IF has_function_privilege(api_role, 'public.coach_is_disabled(uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'An API role can execute the internal coach state helper';
    END IF;
  END LOOP;
END;
$test$;

ROLLBACK;
