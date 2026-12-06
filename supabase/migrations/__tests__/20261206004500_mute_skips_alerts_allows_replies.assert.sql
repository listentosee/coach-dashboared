-- Disposable or preview database only. Fixtures and test ACLs are rolled back.
-- Checks: a muted conversation is left out of the unread digest count, the
-- member who muted can still post, a non-member still cannot, and a signed-in
-- caller still sees only their own digest row.
BEGIN;

-- Historical replay revokes these table grants. Temporary grants let the test
-- exercise the RLS checks as the API-facing role.
GRANT SELECT ON TABLE public.conversations, public.conversation_members TO authenticated;
GRANT SELECT, INSERT ON TABLE public.messages TO authenticated;

DO $assert$
DECLARE
  muter uuid := gen_random_uuid();
  sender uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  muted_conversation uuid := gen_random_uuid();
  open_conversation uuid := gen_random_uuid();
  observed integer;
  observed_rows integer;
BEGIN
  IF NOT (SELECT p.prosecdef FROM pg_proc p
          WHERE p.oid = 'public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])'::regprocedure) THEN
    RAISE EXCEPTION 'Expected fetch_unread_alert_candidates to run as its owner';
  END IF;
  IF has_function_privilege('anon', 'public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])', 'EXECUTE')
    OR NOT has_function_privilege('coach_app', 'public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])', 'EXECUTE')
    OR NOT has_function_privilege('coach_admin', 'public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'fetch_unread_alert_candidates EXECUTE grants changed';
  END IF;

  INSERT INTO auth.users (id) VALUES (muter), (sender), (outsider);
  INSERT INTO public.profiles (id, email, role, full_name, first_name, last_name, school_name)
  VALUES
    (muter, muter::text || '@mute.invalid', 'coach', 'Fixture Muter', 'Fixture', 'Muter', 'Fixture School'),
    (sender, sender::text || '@mute.invalid', 'coach', 'Fixture Sender', 'Fixture', 'Sender', 'Fixture School'),
    (outsider, outsider::text || '@mute.invalid', 'coach', 'Fixture Outsider', 'Fixture', 'Outsider', 'Fixture School');

  INSERT INTO public.conversations (id, type, title, created_by)
  VALUES (muted_conversation, 'group', 'Fixture muted', sender),
         (open_conversation, 'group', 'Fixture open', sender);
  INSERT INTO public.conversation_members (conversation_id, user_id, role, muted_until)
  VALUES (muted_conversation, muter, 'member', now() + interval '100 years'),
         (muted_conversation, sender, 'member', NULL),
         (open_conversation, muter, 'member', NULL),
         (open_conversation, sender, 'member', NULL);

  -- The sender posts twice where the muter muted and once where they did not.
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', sender)::text, true);
  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES (muted_conversation, sender, 'Fixture muted 1'),
         (muted_conversation, sender, 'Fixture muted 2'),
         (open_conversation, sender, 'Fixture open 1');

  -- The muter can still post in the conversation they muted.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', muter)::text, true);
  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES (muted_conversation, muter, 'Fixture reply while muted');

  -- A non-member still cannot post.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', outsider)::text, true);
  BEGIN
    INSERT INTO public.messages (conversation_id, sender_id, body)
    VALUES (open_conversation, outsider, 'Fixture outsider');
    RAISE EXCEPTION 'A non-member posted in a conversation';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- A signed-in caller sees only their own digest row.
  SELECT count(*) INTO observed_rows
  FROM public.fetch_unread_alert_candidates(1440, muter, true, ARRAY['coach']);
  IF observed_rows <> 0 THEN
    RAISE EXCEPTION 'A signed-in caller read another member''s digest row';
  END IF;
  RESET ROLE;

  -- The digest workload counts only the conversation that is not muted.
  SET LOCAL ROLE coach_app;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'coach_app')::text, true);
  SELECT unread_count INTO observed
  FROM public.fetch_unread_alert_candidates(1440, muter, true, ARRAY['coach']);
  IF observed IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Expected 1 unread for the muter, observed %', observed;
  END IF;

  -- The sender muted nothing; their unread is the muter's reply.
  SELECT unread_count INTO observed
  FROM public.fetch_unread_alert_candidates(1440, sender, true, ARRAY['coach']);
  IF observed IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Expected 1 unread for the sender, observed %', observed;
  END IF;
  RESET ROLE;

  -- Once every unread conversation is muted, the member drops out of the digest.
  UPDATE public.conversation_members SET muted_until = now() + interval '1 day'
  WHERE conversation_id = open_conversation AND user_id = muter;
  SET LOCAL ROLE coach_app;
  SELECT count(*) INTO observed_rows
  FROM public.fetch_unread_alert_candidates(1440, muter, true, ARRAY['coach']);
  IF observed_rows <> 0 THEN
    RAISE EXCEPTION 'A member with only muted unread conversations is still a digest candidate';
  END IF;

  -- An expired mute counts again.
  RESET ROLE;
  UPDATE public.conversation_members SET muted_until = now() - interval '1 minute'
  WHERE conversation_id = open_conversation AND user_id = muter;
  SET LOCAL ROLE coach_app;
  SELECT unread_count INTO observed
  FROM public.fetch_unread_alert_candidates(1440, muter, true, ARRAY['coach']);
  IF observed IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Expected an expired mute to count again, observed %', observed;
  END IF;
  RESET ROLE;
END;
$assert$;

ROLLBACK;
