-- The catalog checks are read-only. Behavior is enabled only for a marked
-- disposable database and all fixture rows are rolled back.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.admin_message_read_status(uuid,uuid)'::regprocedure;
  subject name;
  relation regclass;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'record'::regtype
      AND p.proretset AND p.proconfig = ARRAY['search_path=""']
      AND p.proargnames = ARRAY['p_actor', 'p_message', 'user_id', 'read_at', 'full_name', 'first_name', 'last_name', 'email']
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'admin_message_read_status') <> 1 THEN
    RAISE EXCEPTION 'Message read status routine or projection differs';
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_admin'::regrole)
      OR (acl.grantee = 'coach_admin'::regrole AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Message read status routine direct ACL differs';
  END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
  LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_admin')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Message read status routine effective ACL differs';
    END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    FOREACH relation IN ARRAY ARRAY[
      'public.messages'::regclass, 'public.profiles'::regclass, 'public.message_read_receipts'::regclass
    ] LOOP
      IF has_any_column_privilege(subject, relation, 'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(subject, relation, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      THEN
        RAISE EXCEPTION 'A workload has direct message, profile or receipt table privileges';
      END IF;
    END LOOP;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3j_local_fixture}
\if :b3j_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  admin_id constant uuid := 'b3a00000-0000-4000-8000-000000000071';
  member_id constant uuid := 'b3a00000-0000-4000-8000-000000000072';
  reader_id constant uuid := 'b3a00000-0000-4000-8000-000000000073';
  conversation_id constant uuid := 'b3a00000-0000-4000-8000-000000000074';
  message_id constant uuid := 'b3a00000-0000-4000-8000-000000000075';
  neighbor_id constant uuid := 'b3a00000-0000-4000-8000-000000000076';
  unread_id constant uuid := 'b3a00000-0000-4000-8000-000000000077';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3j read status assertion fixture'
  THEN RAISE EXCEPTION 'Message read status behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users (id) VALUES (admin_id), (member_id), (reader_id);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name)
  VALUES (admin_id,admin_id || '@test.invalid','admin','Fixture Admin','Fixture','Admin','Fixture'),
    (member_id,member_id || '@test.invalid','coach','Fixture Member','Fixture','Member','Fixture');
  INSERT INTO public.conversations (id,type,title,created_by)
  VALUES (conversation_id,'group','Fixture conversation',member_id);
  INSERT INTO public.conversation_members (conversation_id,user_id)
  VALUES (conversation_id,member_id), (conversation_id,reader_id);
  INSERT INTO public.messages (id,conversation_id,sender_id,body)
  VALUES (message_id,conversation_id,member_id,'Fixture message'),
    (neighbor_id,conversation_id,member_id,'Fixture other message'),
    (unread_id,conversation_id,member_id,'Fixture empty message');
  INSERT INTO public.message_read_receipts (message_id,user_id,read_at)
  VALUES (message_id,member_id,'2026-01-01 00:01:00+00'),
    (message_id,reader_id,'2026-01-01 00:02:00+00'),
    (neighbor_id,member_id,'2026-01-01 00:03:00+00');

  PERFORM set_config('coach_b3j.admin', admin_id::text, true);
  PERFORM set_config('coach_b3j.member', member_id::text, true);
  PERFORM set_config('coach_b3j.reader', reader_id::text, true);
  PERFORM set_config('coach_b3j.message', message_id::text, true);
  PERFORM set_config('coach_b3j.unread', unread_id::text, true);
END;
$fixture$;

SET LOCAL ROLE coach_admin;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.admin_message_read_status(current_setting('coach_b3j.admin')::uuid,
      current_setting('coach_b3j.message')::uuid);
    RAISE EXCEPTION 'A non-gateway session reached the admin projection';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Message read status admin scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_admin;

DO $gateway$
DECLARE
  admin_id constant uuid := current_setting('coach_b3j.admin')::uuid;
  member_id constant uuid := current_setting('coach_b3j.member')::uuid;
  reader_id constant uuid := current_setting('coach_b3j.reader')::uuid;
  message_id constant uuid := current_setting('coach_b3j.message')::uuid;
  got jsonb;
BEGIN
  SELECT jsonb_agg(to_jsonb(result) - 'ordinality' ORDER BY result.ordinality) INTO got
  FROM public.admin_message_read_status(admin_id,message_id) WITH ORDINALITY AS result;
  IF got IS DISTINCT FROM jsonb_build_array(
    jsonb_build_object('user_id',reader_id,'read_at','2026-01-01 00:02:00+00'::timestamptz,
      'full_name',NULL::text,'first_name',NULL::text,'last_name',NULL::text,'email',NULL::text),
    jsonb_build_object('user_id',member_id,'read_at','2026-01-01 00:01:00+00'::timestamptz,
      'full_name','Fixture Member','first_name','Fixture','last_name','Member','email',member_id || '@test.invalid')
  ) OR EXISTS (SELECT FROM public.admin_message_read_status(admin_id,current_setting('coach_b3j.unread')::uuid))
  THEN
    RAISE EXCEPTION 'Admin projection returned the wrong rows, fields or order';
  END IF;

  BEGIN
    PERFORM public.admin_message_read_status(member_id,message_id);
    RAISE EXCEPTION 'A member actor reached the admin projection';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Message read status admin scope denied' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.admin_message_read_status(admin_id,'b3a00000-0000-4000-8000-000000000079');
    RAISE EXCEPTION 'A missing message reached the admin projection';
  EXCEPTION WHEN no_data_found THEN
    IF SQLERRM IS DISTINCT FROM 'Message not found' THEN RAISE; END IF;
  END;
END;
$gateway$;
RESET ROLE;

\if :{?b3j_session_projection}
\if :b3j_session_projection
SET LOCAL ROLE authenticated;
DO $session$
DECLARE
  selected_message constant uuid := current_setting('coach_b3j.message')::uuid;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', current_setting('coach_b3j.admin'), true);
  IF NOT EXISTS (SELECT FROM public.messages WHERE id = selected_message)
    OR EXISTS (SELECT FROM public.message_read_receipts receipt WHERE receipt.message_id = selected_message)
  THEN RAISE EXCEPTION 'The nonmember admin session should see the message and no receipt rows'; END IF;

  PERFORM set_config('request.jwt.claim.sub', current_setting('coach_b3j.member'), true);
  IF NOT EXISTS (SELECT FROM public.messages WHERE id = selected_message)
    OR (SELECT count(*) FROM public.message_read_receipts receipt WHERE receipt.message_id = selected_message) <> 2
  THEN RAISE EXCEPTION 'The member session should retain its receipt reads'; END IF;
END;
$session$;
RESET ROLE;
\endif
\endif

RESET SESSION AUTHORIZATION;
ROLLBACK;
\endif
\endif
