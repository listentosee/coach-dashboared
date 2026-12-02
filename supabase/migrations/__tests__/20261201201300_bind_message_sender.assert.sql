-- Run on a disposable or preview database after the message sender migration.
-- Fixtures and replay-only test ACLs are rolled back.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.messages'::regclass
      AND tgname = 'guard_message_sender'
      AND tgenabled = 'O'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Expected the message sender trigger';
  END IF;
  IF pg_catalog.has_function_privilege('anon', 'public.guard_message_sender()', 'EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated', 'public.guard_message_sender()', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'API callers can directly execute the message sender trigger function';
  END IF;
END $$;

-- Historical replay revokes these table grants. Temporary grants let the test
-- exercise both the existing RLS checks and the trigger as API-facing roles.
GRANT SELECT ON TABLE public.conversations, public.conversation_members TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.messages TO authenticated;
GRANT SELECT, INSERT ON TABLE public.messages TO service_role;
GRANT INSERT ON TABLE public.messages TO anon;

DO $$
DECLARE
  member_a uuid := gen_random_uuid();
  member_b uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  group_id uuid := gen_random_uuid();
  message_id public.messages.id%TYPE;
  service_message_id public.messages.id%TYPE;
  announcement_id uuid;
  direct_conversation_id uuid;
BEGIN
  INSERT INTO auth.users (id) VALUES (member_a), (member_b), (admin_id);
  INSERT INTO public.profiles (id, email, role, full_name, first_name, last_name, school_name)
  VALUES
    (member_a, member_a::text || '@message-sender.invalid', 'coach', 'Fixture Member A', 'Fixture', 'A', 'Fixture School'),
    (member_b, member_b::text || '@message-sender.invalid', 'coach', 'Fixture Member B', 'Fixture', 'B', 'Fixture School'),
    (admin_id, admin_id::text || '@message-sender.invalid', 'admin', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture School');

  INSERT INTO public.conversations (id, type, title, created_by)
  VALUES (group_id, 'group', 'Fixture conversation', member_a);
  INSERT INTO public.conversation_members (conversation_id, user_id, role)
  VALUES (group_id, member_a, 'member'), (group_id, member_b, 'member');

  SET LOCAL ROLE authenticated;
  PERFORM pg_catalog.set_config('request.jwt.claim.sub', '', true);
  PERFORM pg_catalog.set_config('request.jwt.claim.role', '', true);
  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', member_a)::text, true
  );

  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES (group_id, member_a, 'Fixture user message')
  RETURNING id INTO message_id;

  BEGIN
    INSERT INTO public.messages (conversation_id, sender_id, body)
    VALUES (group_id, member_b, 'Fixture rejected sender');
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for a different sender';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Message sender must be the authenticated caller' THEN
      RAISE;
    END IF;
  END;

  direct_conversation_id := public.create_dm_conversation(member_b, 'Fixture direct message');
  IF direct_conversation_id IS NULL THEN
    RAISE EXCEPTION 'Expected a direct conversation ID';
  END IF;

  PERFORM pg_catalog.set_config(
    'request.jwt.claims', pg_catalog.jsonb_build_object('role', 'authenticated', 'sub', admin_id)::text, true
  );
  UPDATE public.messages SET body = 'Fixture admin edit' WHERE id = message_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Existing admin message editing did not work';
  END IF;

  BEGIN
    UPDATE public.messages SET sender_id = member_b WHERE id = message_id;
    RAISE EXCEPTION 'Expected SQLSTATE 42501 when changing a sender';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Message sender cannot be changed by an API caller' THEN
      RAISE;
    END IF;
  END;

  announcement_id := public.create_announcement_and_broadcast('Fixture announcement', 'Fixture broadcast');
  IF announcement_id IS NULL THEN
    RAISE EXCEPTION 'Expected the admin broadcast to create an announcement';
  END IF;

  RESET ROLE;
  SET LOCAL ROLE anon;
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"anon"}', true);
  BEGIN
    INSERT INTO public.messages (conversation_id, sender_id, body)
    VALUES (group_id, member_a, 'Fixture anonymous sender');
    RAISE EXCEPTION 'Expected SQLSTATE 42501 for an anonymous sender';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Message sender must be the authenticated caller' THEN
      RAISE;
    END IF;
  END;
  RESET ROLE;

  SET LOCAL ROLE service_role;
  PERFORM pg_catalog.set_config('request.jwt.claims', '{"role":"service_role"}', true);
  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES (group_id, member_b, 'Fixture trusted sender')
  RETURNING id INTO service_message_id;
  RESET ROLE;

  IF NOT EXISTS (SELECT 1 FROM public.messages WHERE id = message_id AND sender_id = member_a)
    OR NOT EXISTS (SELECT 1 FROM public.messages WHERE conversation_id = announcement_id AND sender_id = admin_id)
    OR NOT EXISTS (SELECT 1 FROM public.messages WHERE id = service_message_id AND sender_id = member_b)
  THEN
    RAISE EXCEPTION 'A legitimate writer failed to preserve the expected sender';
  END IF;
END $$;

ROLLBACK;
