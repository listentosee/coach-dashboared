-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 97063de986c74c3b790aed7730f08718cc2cad22d4edf3de76ca37d44e598a2b
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class messages, pg_class members, pg_class profiles, pg_class queue
    WHERE messages.oid = to_regclass('public.messages')
      AND members.oid = to_regclass('public.conversation_members')
      AND profiles.oid = to_regclass('public.profiles')
      AND queue.oid = to_regclass('public.admin_alert_queue')
      AND queue.relowner = 'postgres'::regrole AND queue.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = messages.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype),
            ('conversation_id', 'uuid'::regtype), ('sender_id', 'uuid'::regtype))) = 3
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = members.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('conversation_id', 'uuid'::regtype), ('user_id', 'uuid'::regtype))) = 2
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = profiles.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype), ('role', 'public.user_role'::regtype))) = 2
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = queue.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('recipient_id', 'uuid'::regtype), ('message_id', 'uuid'::regtype))) = 2
      AND EXISTS (
        SELECT FROM pg_index pair_index
        WHERE pair_index.indrelid = queue.oid AND pair_index.indisunique
          AND pair_index.indisvalid AND pair_index.indimmediate
          AND pair_index.indpred IS NULL AND pair_index.indnkeyatts = 2
          AND pg_get_indexdef(pair_index.indexrelid, 1, true) = 'recipient_id'
          AND pg_get_indexdef(pair_index.indexrelid, 2, true) = 'message_id'
      )
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'message_queue_admin_alerts'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.message_queue_admin_alerts(uuid, uuid)')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3m scoped message admin alert queue')
  ) THEN
    RAISE EXCEPTION 'Scoped message alert queue migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.message_queue_admin_alerts(p_actor uuid, p_message_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $message_queue_admin_alerts$
DECLARE
  message_conversation uuid;
  has_recipients boolean;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Message alert queue scope denied'; END IF;

  SELECT message.conversation_id INTO message_conversation
  FROM public.messages message
  WHERE message.id = p_message_id AND message.sender_id = p_actor
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Message alert queue scope denied';
  END IF;

  WITH recipients AS MATERIALIZED (
    SELECT member.user_id
    FROM public.conversation_members member
    JOIN public.profiles recipient ON recipient.id = member.user_id AND recipient.role = 'admin'
    WHERE member.conversation_id = message_conversation AND member.user_id <> p_actor
    FOR SHARE OF member, recipient
  ), queued AS (
    INSERT INTO public.admin_alert_queue(recipient_id, message_id)
    SELECT user_id, p_message_id FROM recipients ORDER BY user_id
    ON CONFLICT (recipient_id, message_id) DO NOTHING
  )
  SELECT EXISTS (SELECT FROM recipients) INTO has_recipients;

  RETURN has_recipients;
END;
$message_queue_admin_alerts$;

REVOKE ALL ON FUNCTION public.message_queue_admin_alerts(uuid, uuid)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.message_queue_admin_alerts(uuid, uuid) TO coach_app;
COMMENT ON FUNCTION public.message_queue_admin_alerts(uuid, uuid) IS 'coach-dashboard B3m scoped message admin alert queue';

DO $acl$
DECLARE
  routine regprocedure := 'public.message_queue_admin_alerts(uuid, uuid)'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  app_role oid := 'coach_app'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, app_role)
      OR (acl.grantee = app_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped message alert queue direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = app_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped message alert queue effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
