-- Run after both migrations on a disposable database. All fixtures roll back.
BEGIN;

DO $$
DECLARE
  user_a uuid := gen_random_uuid();
  user_b uuid := gen_random_uuid();
  conversation_a uuid := gen_random_uuid();
  conversation_b uuid := gen_random_uuid();
  message_a uuid := gen_random_uuid();
  message_b uuid := gen_random_uuid();
  campaign_fixture uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES (user_a, user_a::text || '@rpc-lockdown.invalid'),
         (user_b, user_b::text || '@rpc-lockdown.invalid');

  INSERT INTO public.conversations (id, type, title, created_by)
  VALUES (conversation_a, 'group', 'Fixture A', user_a),
         (conversation_b, 'group', 'Fixture B', user_b);

  INSERT INTO public.conversation_members (conversation_id, user_id, last_read_at)
  VALUES (conversation_a, user_a, now() - interval '1 day'),
         (conversation_b, user_b, now() - interval '1 day');

  INSERT INTO public.messages (id, conversation_id, sender_id, body)
  VALUES (message_a, conversation_a, user_b, 'Fixture message A'),
         (message_b, conversation_b, user_a, 'Fixture message B');

  INSERT INTO public.competitor_announcement_campaigns (id, subject, body_markdown, body_html, created_by)
  VALUES (campaign_fixture, 'Fixture campaign', '', '', user_a);

  IF NOT pg_catalog.has_function_privilege('anon', 'public.is_admin_user()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Expected anonymous RLS helper execution';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.prosecdef
      AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
      AND p.oid <> 'public.is_admin_user()'::regprocedure
      AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Expected other public definer functions to exclude anonymous execution';
  END IF;

  IF pg_catalog.has_function_privilege('authenticated', 'public.job_queue_claim(integer, interval)', 'EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated', 'public.run_season_archive(text, boolean)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Expected service-only grants to stay restricted';
  END IF;

  SET LOCAL ROLE anon;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"anon"}', true);

  BEGIN
    PERFORM public.list_users_minimal();
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for the anonymous directory call';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    PERFORM public.get_recent_messages_for_user(user_a);
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for the anonymous messaging call';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  IF EXISTS (SELECT 1 FROM public.competitor_announcement_campaigns WHERE id = campaign_fixture) THEN
    RAISE EXCEPTION 'Expected the anonymous RLS read to return no fixtures';
  END IF;

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', user_b)::text,
    true
  );

  IF EXISTS (SELECT 1 FROM public.get_recent_messages_for_user(user_a))
    OR EXISTS (SELECT 1 FROM public.list_conversations_summary(user_a))
    OR EXISTS (SELECT 1 FROM public.search_message_items(user_a, 'Fixture'))
  THEN
    RAISE EXCEPTION 'Expected no cross-user messaging results';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.get_recent_messages_for_user(user_b) WHERE id = message_b)
    OR NOT EXISTS (SELECT 1 FROM public.list_conversations_summary(user_b) WHERE id = conversation_b)
    OR NOT EXISTS (SELECT 1 FROM public.search_message_items(user_b, 'Fixture') WHERE id = message_b)
  THEN
    RAISE EXCEPTION 'Expected the second caller to see their own fixtures';
  END IF;

  BEGIN
    PERFORM public.archive_all_messages_in_conversation(conversation_a, user_a);
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for the cross-user archive call';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    PERFORM public.job_queue_mark_succeeded(gen_random_uuid(), NULL::jsonb);
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for the authenticated maintenance call';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  PERFORM pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', user_a)::text,
    true
  );

  IF NOT EXISTS (SELECT 1 FROM public.get_recent_messages_for_user(user_a) WHERE id = message_a)
    OR NOT EXISTS (SELECT 1 FROM public.list_conversations_summary(user_a) WHERE id = conversation_a)
    OR NOT EXISTS (SELECT 1 FROM public.search_message_items(user_a, 'Fixture') WHERE id = message_a)
  THEN
    RAISE EXCEPTION 'Expected the first caller to see their own fixtures';
  END IF;

  RESET ROLE;
  PERFORM pg_catalog.set_config('request.jwt.claims', '', true);

  IF EXISTS (
    SELECT 1 FROM public.message_user_state
    WHERE user_id = user_a AND message_id = message_a AND archived_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Expected the cross-user archive call to leave the fixture untouched';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.get_recent_messages_for_user(user_a) WHERE id = message_a)
    OR public.count_unread_messages(user_a) IS DISTINCT FROM 1
  THEN
    RAISE EXCEPTION 'Expected trusted calls to see the first caller fixtures';
  END IF;

  SET LOCAL ROLE service_role;
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"service_role"}', true);

  IF NOT EXISTS (
    SELECT 1 FROM public.fetch_unread_alert_candidates(1440, user_a, true, ARRAY['coach'])
    WHERE coach_id = user_a AND unread_count = 1
  ) THEN
    RAISE EXCEPTION 'Expected the unread notification worker to see the first caller fixture';
  END IF;
END
$$;

ROLLBACK;
