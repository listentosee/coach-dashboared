-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 419bd73671cd95d88993626f08da4c60355f175b4ce5949aac25d63f963c40e1
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class receipt
    WHERE receipt.oid = to_regclass('public.message_read_receipts')
      AND receipt.relowner = 'postgres'::regrole AND receipt.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = receipt.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
          AND (a.attname, a.atttypid) IN (('message_id', 'uuid'::regtype),
            ('user_id', 'uuid'::regtype), ('read_at', 'timestamptz'::regtype))) = 3
      AND EXISTS (
        SELECT FROM pg_class message JOIN pg_attribute a ON a.attrelid = message.oid
        WHERE message.oid = to_regclass('public.messages')
          AND message.relowner = 'postgres'::regrole AND message.relrowsecurity
          AND a.attname = 'id' AND a.atttypid = 'uuid'::regtype AND NOT a.attisdropped
      )
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'admin_message_read_status'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.admin_message_read_status(uuid, uuid)')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3j scoped message read status')
  ) THEN
    RAISE EXCEPTION 'Scoped message read status migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_message_read_status(p_actor uuid, p_message uuid)
RETURNS TABLE (user_id uuid, read_at timestamptz, full_name text, first_name text, last_name text, email text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $admin_message_read_status$
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Message read status admin scope denied';
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Message read status admin scope denied';
  END IF;

  PERFORM FROM public.messages message WHERE message.id = p_message FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Message not found';
  END IF;

  RETURN QUERY
  SELECT receipt.user_id, receipt.read_at, profile.full_name, profile.first_name, profile.last_name, profile.email
  FROM public.message_read_receipts receipt
  LEFT JOIN public.profiles profile ON profile.id = receipt.user_id
  WHERE receipt.message_id = p_message
  ORDER BY receipt.read_at DESC;
END;
$admin_message_read_status$;

REVOKE ALL ON FUNCTION public.admin_message_read_status(uuid, uuid)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_message_read_status(uuid, uuid) TO coach_admin;
COMMENT ON FUNCTION public.admin_message_read_status(uuid, uuid) IS 'coach-dashboard B3j scoped message read status';

DO $acl$
DECLARE
  routine regprocedure := 'public.admin_message_read_status(uuid, uuid)'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  admin_role oid := 'coach_admin'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, admin_role)
      OR (acl.grantee = admin_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped message read status direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = admin_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped message read status effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
