-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 8661e1ecaa952b666f753bbf0a9ddc853f44d50d59cc6da19d1759749b439c31
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class links
    WHERE links.oid = to_regclass('public.analytics_share_links')
      AND links.relowner = 'postgres'::regrole AND links.relrowsecurity
      AND EXISTS (
        SELECT FROM pg_attribute token JOIN pg_constraint token_key ON token_key.conrelid = token.attrelid
        WHERE token.attrelid = links.oid AND token.attname = 'token' AND token.atttypid = 'text'::regtype
          AND token.attnotnull AND NOT token.attisdropped
          AND token_key.contype = 'u' AND token_key.conkey = ARRAY[token.attnum]
      )
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname IN ('admin_create_analytics_share_link', 'analytics_share_link_redeem')
      AND (NOT COALESCE(routine.oid = ANY(ARRAY[to_regprocedure('public.admin_create_analytics_share_link(uuid, text, integer, integer)'), to_regprocedure('public.analytics_share_link_redeem(text)')]), false)
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3k scoped analytics sharing')
  ) THEN
    RAISE EXCEPTION 'Scoped analytics share migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_create_analytics_share_link(
  p_actor uuid, p_token_digest text, p_expires_in_days integer, p_max_uses integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $create_share_link$
DECLARE
  link public.analytics_share_links%ROWTYPE;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Analytics share admin scope denied';
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Analytics share admin scope denied';
  END IF;

  IF p_token_digest IS NULL OR p_token_digest !~ '^[a-f0-9]{64}$'
    OR p_expires_in_days IS NULL OR p_expires_in_days NOT BETWEEN 1 AND 365
    OR p_max_uses IS NULL OR p_max_uses NOT BETWEEN 1 AND 500
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid analytics share link settings';
  END IF;

  INSERT INTO public.analytics_share_links (token, report_type, expires_at, max_uses, created_by)
  VALUES (p_token_digest, 'analytics_donor', clock_timestamp() + p_expires_in_days * interval '24 hours', p_max_uses, p_actor)
  RETURNING * INTO link;

  RETURN jsonb_build_object('id', link.id, 'report_type', link.report_type,
    'expires_at', link.expires_at, 'max_uses', link.max_uses, 'use_count', link.use_count,
    'last_used_at', link.last_used_at, 'revoked_at', link.revoked_at, 'created_by', link.created_by,
    'created_at', link.created_at);
END;
$create_share_link$;

CREATE OR REPLACE FUNCTION public.analytics_share_link_redeem(p_token_digest text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $redeem_share_link$
DECLARE
  link public.analytics_share_links%ROWTYPE;
  checked_at timestamptz;
  missing constant jsonb := jsonb_build_object('report_type', NULL::text, 'outcome', 'missing');
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Analytics share redemption scope denied';
  END IF;
  IF p_token_digest IS NULL OR p_token_digest !~ '^[a-f0-9]{64}$' THEN RETURN missing; END IF;

  SELECT existing.* INTO link
  FROM public.analytics_share_links existing
  WHERE existing.token = p_token_digest AND existing.report_type = 'analytics_donor'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN missing; END IF;

  checked_at := clock_timestamp();
  IF link.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('report_type', link.report_type, 'outcome', 'revoked'); END IF;
  IF link.expires_at < checked_at THEN RETURN jsonb_build_object('report_type', link.report_type, 'outcome', 'expired'); END IF;
  IF link.use_count >= link.max_uses THEN RETURN jsonb_build_object('report_type', link.report_type, 'outcome', 'exhausted'); END IF;

  UPDATE public.analytics_share_links existing
  SET use_count = existing.use_count + 1, last_used_at = checked_at
  WHERE existing.id = link.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Analytics share link was not consumed'; END IF;
  RETURN jsonb_build_object('report_type', link.report_type, 'outcome', 'valid');
END;
$redeem_share_link$;

REVOKE ALL ON FUNCTION public.admin_create_analytics_share_link(uuid, text, integer, integer)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_create_analytics_share_link(uuid, text, integer, integer) TO coach_admin;
COMMENT ON FUNCTION public.admin_create_analytics_share_link(uuid, text, integer, integer) IS 'coach-dashboard B3k scoped analytics sharing';

REVOKE ALL ON FUNCTION public.analytics_share_link_redeem(text)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.analytics_share_link_redeem(text) TO coach_app;
COMMENT ON FUNCTION public.analytics_share_link_redeem(text) IS 'coach-dashboard B3k scoped analytics sharing';

DO $acl$
DECLARE
  rule record;
  subject oid;
  owner_role oid := 'postgres'::regrole;
BEGIN
  FOR rule IN SELECT * FROM (VALUES
    ('public.admin_create_analytics_share_link(uuid, text, integer, integer)'::regprocedure, 'coach_admin'::regrole),
    ('public.analytics_share_link_redeem(text)'::regprocedure, 'coach_app'::regrole)
  ) rules(signature, allowed_role) LOOP
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = rule.signature AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, rule.allowed_role)
        OR (acl.grantee = rule.allowed_role AND acl.is_grantable))
    ) THEN RAISE EXCEPTION 'Scoped analytics share direct ACL does not match'; END IF;

    FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
      'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
      'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
      IF has_function_privilege(subject, rule.signature, 'EXECUTE') IS DISTINCT FROM (subject = rule.allowed_role)
        OR has_function_privilege(subject, rule.signature, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Scoped analytics share effective ACL does not match'; END IF;
    END LOOP;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
