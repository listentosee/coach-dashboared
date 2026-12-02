-- Run after expand on a disposable Supabase database. All fixtures roll back.
BEGIN;
-- Let fixture DELETE statements reach the Storage policies on hosted previews.
SELECT pg_catalog.set_config('storage.allow_delete_query', 'true', true);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'messages' AND NOT public) THEN
    RAISE EXCEPTION 'Expected the private messages bucket';
  END IF;

  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname = 'storage' AND tablename = 'objects'
        AND policyname IN ('messages_attachment_select_guard', 'messages_attachment_insert_guard',
          'messages_attachment_update_guard', 'messages_attachment_delete_guard')
        AND permissive = 'RESTRICTIVE') <> 4 THEN
    RAISE EXCEPTION 'Expected restrictive policies protecting the new namespace during expand';
  END IF;

  IF has_table_privilege('authenticated', 'public.message_attachment_objects', 'INSERT,UPDATE,DELETE')
    OR has_table_privilege('authenticated', 'public.message_attachment_conversations', 'INSERT,UPDATE,DELETE')
  THEN
    RAISE EXCEPTION 'Expected direct attachment binding mutations to be denied';
  END IF;
END $$;

-- Reproduce the existing application principals on SQL-only preview replay.
-- These fixture-only grants do not modify the application's migration ACLs.
GRANT SELECT, INSERT ON public.messages TO authenticated;
GRANT SELECT ON public.conversations, public.conversation_members TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated, anon;

DO $$
DECLARE
  uploader uuid := gen_random_uuid();
  recipient uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  conv_a uuid := gen_random_uuid();
  conv_b uuid := gen_random_uuid();
  announcement uuid;
  new_key text;
  draft_key text;
  missing_key text;
  rejected_body text;
  announcement_key text;
  legacy_key text := uploader::text || '/fixture legacy.txt';
  legacy_pending text := uploader::text || '/fixture draft.txt';
BEGIN
  INSERT INTO auth.users (id) VALUES (uploader), (recipient), (outsider), (admin_id);
  INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name, role)
  VALUES
    (uploader, uploader::text || '@fixture.invalid', 'Fixture Uploader', 'Fixture', 'Uploader', 'Fixture', 'coach'),
    (recipient, recipient::text || '@fixture.invalid', 'Fixture Recipient', 'Fixture', 'Recipient', 'Fixture', 'coach'),
    (outsider, outsider::text || '@fixture.invalid', 'Fixture Outsider', 'Fixture', 'Outsider', 'Fixture', 'coach'),
    (admin_id, admin_id::text || '@fixture.invalid', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture', 'admin');

  INSERT INTO public.conversations (id, type, title, created_by)
  VALUES (conv_a, 'dm', 'Fixture A', uploader), (conv_b, 'dm', 'Fixture B', recipient);
  INSERT INTO public.conversation_members (conversation_id, user_id, role)
  VALUES (conv_a, uploader, 'member'), (conv_a, recipient, 'member'),
    (conv_b, recipient, 'member'), (conv_b, outsider, 'member');

  -- Seed already-approved legacy bindings separately from the new publish path.
  INSERT INTO storage.objects (bucket_id, name, owner)
  VALUES ('messages', legacy_key, uploader), ('messages', legacy_pending, uploader);
  INSERT INTO public.message_attachment_objects (object_key, uploader_id, published)
  VALUES (legacy_key, uploader, true), (legacy_pending, uploader, false);
  INSERT INTO public.message_attachment_conversations (object_key, conversation_id)
  VALUES (legacy_key, conv_a);

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', uploader)::text, true);

  new_key := public.reserve_message_attachment('Fixture File.png');
  draft_key := public.reserve_message_attachment('draft.pdf');
  IF new_key = draft_key OR new_key NOT LIKE (uploader::text || '/attachments/%/Fixture-File.png') THEN
    RAISE EXCEPTION 'Expected a distinct reserved server-side key under the actor';
  END IF;

  INSERT INTO storage.objects (bucket_id, name, owner_id)
  VALUES ('messages', new_key, uploader::text), ('messages', draft_key, uploader::text);
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = draft_key) THEN
    RAISE EXCEPTION 'Uploader could not read a pending attachment';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', recipient)::text, true);
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name IN (draft_key, new_key)) THEN
    RAISE EXCEPTION 'Another session could read an unpublished attachment during expand';
  END IF;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name, owner_id)
    VALUES ('messages', recipient::text || '/attachments/unreserved/a.txt', recipient::text);
    RAISE EXCEPTION 'Expected RLS to refuse direct upload without a reservation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', uploader)::text, true);

  missing_key := public.reserve_message_attachment('missing.pdf');
  rejected_body := '[pending](/api/messaging/file?path=' || replace(draft_key, '/', '%2F') || ')'
    || '[missing](/api/messaging/file?path=' || replace(missing_key, '/', '%2F') || ')';
  BEGIN
    INSERT INTO public.messages (conversation_id, sender_id, body)
    VALUES (conv_a, uploader, rejected_body);
    RAISE EXCEPTION 'Expected publication of a missing attachment to be refused';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.messages WHERE body = rejected_body) THEN
    RAISE EXCEPTION 'Missing attachment did not roll back the message';
  END IF;

  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES (conv_a, uploader, '[fixture](/api/messaging/file?path=' || replace(new_key, '/', '%2F') || ')');

  UPDATE storage.objects SET name = name WHERE bucket_id = 'messages' AND name = new_key;
  IF FOUND THEN RAISE EXCEPTION 'Uploader replaced a published attachment'; END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'messages' AND name IN (new_key, draft_key);
  IF FOUND THEN RAISE EXCEPTION 'Uploader deleted an attachment'; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', recipient)::text, true);
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = new_key) THEN
    RAISE EXCEPTION 'Recipient could not read the published attachment';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = draft_key) THEN
    RAISE EXCEPTION 'A rejected publication made a pending attachment visible';
  END IF;

  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES
    (conv_b, recipient, '[quoted](/api/messaging/file?path=' || replace(new_key, '/', '%2F') || ')'),
    (conv_b, recipient, '[quoted](/api/messaging/file?path=' || replace(draft_key, '/', '%2F') || ')');

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', outsider)::text, true);
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name IN (new_key, draft_key)) THEN
    RAISE EXCEPTION 'Copied links broadened attachment access';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', admin_id)::text, true);
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = new_key) THEN
    RAISE EXCEPTION 'Admin role bypassed attachment membership';
  END IF;

  -- Even a trusted writer cannot grant access for an uploader who does not
  -- currently belong to the target conversation.
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', uploader)::text, true);
  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES (conv_b, uploader, '[unjoined](/api/messaging/file?path=' || replace(new_key, '/', '%2F') || ')');
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', outsider)::text, true);
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = new_key) THEN
    RAISE EXCEPTION 'A nonmember uploader broadened attachment access';
  END IF;

  RESET ROLE;
  INSERT INTO public.conversation_members (conversation_id, user_id, role)
  VALUES (conv_b, uploader, 'member');
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', uploader)::text, true);
  INSERT INTO public.messages (conversation_id, sender_id, body)
  VALUES (conv_b, uploader, '[shared](/api/messaging/file?path=' || replace(new_key, '/', '%2F') || ')'),
    (conv_b, uploader, '[shared again](/api/messaging/file?path=' || replace(new_key, '/', '%2F') || ')');
  UPDATE storage.objects SET name = name WHERE bucket_id = 'messages' AND name = new_key;
  IF FOUND THEN RAISE EXCEPTION 'Uploader replaced an attachment after sharing it again'; END IF;
  DELETE FROM storage.objects WHERE bucket_id = 'messages' AND name = new_key;
  IF FOUND THEN RAISE EXCEPTION 'Uploader deleted an attachment after sharing it again'; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', outsider)::text, true);
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = new_key)
    OR EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = draft_key)
  THEN
    RAISE EXCEPTION 'A recipient in the second conversation could not read only the uploader-shared attachment';
  END IF;

  -- Revoke the second conversation's membership to prove the first grant
  -- survived independently and the second grant still checks current membership.
  RESET ROLE;
  DELETE FROM public.conversation_members
  WHERE conversation_id = conv_b AND user_id IN (recipient, outsider);
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', outsider)::text, true);
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = new_key) THEN
    RAISE EXCEPTION 'A former recipient retained attachment access';
  END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', recipient)::text, true);
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = new_key) THEN
    RAISE EXCEPTION 'The original recipient lost attachment access after the uploader shared it again';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', admin_id)::text, true);
  announcement_key := public.reserve_message_attachment('announcement.txt');
  INSERT INTO storage.objects (bucket_id, name, owner_id)
  VALUES ('messages', announcement_key, admin_id::text);
  announcement := public.create_announcement_and_broadcast(
    'Fixture Announcement', '[fixture](/api/messaging/file?path=' || replace(announcement_key, '/', '%2F') || ')'
  );
  IF announcement IS NULL THEN RAISE EXCEPTION 'Expected an announcement conversation'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', recipient)::text, true);
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = announcement_key) THEN
    RAISE EXCEPTION 'Announcement participant could not read the published attachment';
  END IF;

  RESET ROLE;
  SET LOCAL ROLE anon;
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name IN (new_key, announcement_key)) THEN
    RAISE EXCEPTION 'Anonymous caller accessed protected attachment data';
  END IF;
  IF has_function_privilege('anon', 'public.reserve_message_attachment(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Anonymous caller can reserve an attachment';
  END IF;
  RESET ROLE;

  -- The same assertion is re-run after contract, when the legacy broad policies
  -- have been removed and the recorded conversation bindings become definitive.
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'message_images 1rdzryk_0'
                                      AND schemaname = 'storage' AND tablename = 'objects') THEN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', recipient)::text, true);
    IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = legacy_key)
      OR EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = legacy_pending)
    THEN
      RAISE EXCEPTION 'Expected a legacy conversation member to see only the bound object';
    END IF;

    PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', uploader)::text, true);
    IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name = legacy_pending) THEN
      RAISE EXCEPTION 'Expected the legacy pending uploader to retain access';
    END IF;
    DELETE FROM storage.objects WHERE bucket_id = 'messages' AND name IN (legacy_pending, legacy_key);
    IF FOUND THEN RAISE EXCEPTION 'Legacy attachment could still be removed'; END IF;

    PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', outsider)::text, true);
    IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'messages' AND name IN (legacy_pending, legacy_key)) THEN
      RAISE EXCEPTION 'Unrelated member read a legacy attachment';
    END IF;
    RESET ROLE;
  END IF;
END $$;

ROLLBACK;
