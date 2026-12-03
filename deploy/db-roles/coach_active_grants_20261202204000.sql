-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 091a3874cefc288482dfc480c89776472d84bf65bba307c8655b23e823663f70
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class competitors
    WHERE competitors.oid = to_regclass('public.competitors')
      AND competitors.relowner = 'postgres'::regrole AND competitors.relrowsecurity
      AND (SELECT count(*) FROM pg_attribute a
        WHERE a.attrelid = competitors.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND (a.attname, a.atttypid) IN (('id', 'uuid'::regtype), ('profile_update_token', 'text'::regtype),
            ('profile_update_token_expires', 'timestamptz'::regtype))) = 3
      AND EXISTS (
        SELECT FROM pg_constraint token_key
        JOIN pg_attribute token_column ON token_column.attrelid = competitors.oid
          AND token_column.attname = 'profile_update_token' AND NOT token_column.attisdropped
        JOIN pg_collation token_collation ON token_collation.oid = token_column.attcollation
        WHERE token_key.conrelid = competitors.oid AND token_key.contype = 'u'
          AND token_key.convalidated AND NOT token_key.condeferrable
          AND token_key.conkey = ARRAY[token_column.attnum] AND token_collation.collisdeterministic
      )
  ) OR NOT EXISTS (
    SELECT FROM pg_class c WHERE c.oid = to_regclass('public.agreements')
      AND c.relowner = 'postgres'::regrole AND c.relrowsecurity
  ) OR to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL
    OR to_regprocedure('extensions.digest(text,text)') IS NULL
    OR EXISTS (
      SELECT FROM pg_namespace n WHERE n.nspname = 'participation_security'
        AND (n.nspowner <> 'postgres'::regrole OR obj_description(n.oid, 'pg_namespace') IS DISTINCT FROM 'coach-dashboard B3r private participation reservations')
    ) OR EXISTS (
      SELECT FROM pg_class c WHERE c.oid = to_regclass('participation_security.pending_sends')
        AND (c.relkind <> 'r' OR c.relowner <> 'postgres'::regrole OR obj_description(c.oid, 'pg_class') IS DISTINCT FROM 'coach-dashboard B3r private participation reservations')
    ) OR EXISTS (
      SELECT FROM pg_proc p JOIN (VALUES
      ('reserve_competitor_participation', 'public.reserve_competitor_participation(text, text, text)'),
      ('complete_competitor_participation', 'public.complete_competitor_participation(text, text)'),
      ('release_competitor_participation', 'public.release_competitor_participation(text)')
      ) expected(name, signature) ON expected.name = p.proname
      WHERE p.pronamespace = 'public'::regnamespace
        AND (p.oid IS DISTINCT FROM to_regprocedure(expected.signature)::oid
          OR p.proowner <> 'postgres'::regrole OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3r private participation reservations')
    )
  THEN RAISE EXCEPTION 'Scoped participation reservation prerequisites do not match'; END IF;
END;
$preflight$;

CREATE SCHEMA IF NOT EXISTS participation_security AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA participation_security FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
COMMENT ON SCHEMA participation_security IS 'coach-dashboard B3r private participation reservations';

CREATE TABLE IF NOT EXISTS participation_security.pending_sends (
  competitor_id uuid PRIMARY KEY REFERENCES public.competitors(id) ON DELETE CASCADE,
  handle_digest bytea NOT NULL UNIQUE CHECK (pg_catalog.octet_length(handle_digest) = 32),
  expires_at timestamptz NOT NULL,
  participant_name text NOT NULL,
  recipient_email text NOT NULL,
  template_id text NOT NULL
);
ALTER TABLE participation_security.pending_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE participation_security.pending_sends FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
COMMENT ON TABLE participation_security.pending_sends IS 'coach-dashboard B3r private participation reservations';

CREATE OR REPLACE FUNCTION public.reserve_competitor_participation(
  p_token text, p_email_override text, p_template_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $reserve_participation$
DECLARE
  competitor public.competitors;
  school text;
  recipient text;
  participant text;
  handle text;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Participation reservation scope denied'; END IF;

  IF p_token IS NULL OR pg_catalog.length(p_token) <> 64
    OR p_token COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'link_invalid'); END IF;

  SELECT c.* INTO competitor FROM public.competitors c
  WHERE c.profile_update_token = p_token AND c.profile_update_token_expires > pg_catalog.statement_timestamp()
  FOR UPDATE;
  IF NOT FOUND OR competitor.profile_update_token_expires <= pg_catalog.clock_timestamp()
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'link_invalid'); END IF;
  IF competitor.is_18_or_over IS NOT TRUE
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'adult_required'); END IF;
  IF NULLIF(pg_catalog.btrim(competitor.grade), '') IS NULL
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'grade_required'); END IF;

  recipient := pg_catalog.btrim(COALESCE(NULLIF(p_email_override, ''), NULLIF(competitor.email_personal, ''), competitor.email_school));
  IF recipient IS NULL OR pg_catalog.length(recipient) > 254
    OR recipient COLLATE pg_catalog."C" !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'email_invalid'); END IF;

  SELECT pg_catalog.btrim(profile.school_name) INTO school FROM public.profiles profile WHERE profile.id = competitor.coach_id;
  IF NULLIF(school, '') IS NULL
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'school_required'); END IF;

  IF p_template_id IS NULL OR pg_catalog.length(p_template_id) NOT BETWEEN 1 AND 128
    OR p_template_id IS DISTINCT FROM pg_catalog.btrim(p_template_id)
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid participation template'; END IF;

  DELETE FROM participation_security.pending_sends r
  WHERE r.competitor_id = competitor.id AND r.expires_at <= pg_catalog.clock_timestamp();
  IF EXISTS (SELECT FROM public.agreements a
      WHERE a.competitor_id = competitor.id AND a.status IN ('sent', 'viewed', 'print_ready'))
    OR EXISTS (SELECT FROM participation_security.pending_sends r WHERE r.competitor_id = competitor.id)
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'active_agreement'); END IF;

  handle := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
  participant := competitor.first_name || ' ' || competitor.last_name;
  INSERT INTO participation_security.pending_sends(competitor_id, handle_digest, expires_at,
    participant_name, recipient_email, template_id)
  VALUES (competitor.id, extensions.digest(handle, 'sha256'), pg_catalog.clock_timestamp() + interval '5 minutes',
    participant, recipient, p_template_id);
  RETURN pg_catalog.jsonb_build_object('outcome', 'reserved', 'handle', handle,
    'name', participant, 'grade', competitor.grade, 'school', school, 'email', recipient);
END;
$reserve_participation$;

CREATE OR REPLACE FUNCTION public.complete_competitor_participation(p_handle text, p_provider_request_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $complete_participation$
DECLARE
  participant_id uuid;
  digest bytea;
  reservation participation_security.pending_sends;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Participation reservation scope denied'; END IF;

  IF p_handle IS NULL OR pg_catalog.length(p_handle) <> 64 OR p_handle COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
    OR p_provider_request_id IS NULL OR pg_catalog.length(p_provider_request_id) NOT BETWEEN 1 AND 128
    OR p_provider_request_id COLLATE pg_catalog."C" !~ '^[^[:space:][:cntrl:]]+$'
  THEN RETURN false; END IF;

  digest := extensions.digest(p_handle, 'sha256');
  SELECT r.competitor_id INTO participant_id FROM participation_security.pending_sends r WHERE r.handle_digest = digest;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Match the admission lock order before locking the reservation.
  PERFORM FROM public.competitors c WHERE c.id = participant_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT r.* INTO reservation FROM participation_security.pending_sends r WHERE r.handle_digest = digest FOR UPDATE;
  IF NOT FOUND OR reservation.expires_at <= pg_catalog.clock_timestamp() THEN RETURN false; END IF;

  INSERT INTO public.agreements(competitor_id, provider, template_kind, request_id, status, signers, metadata)
  VALUES (reservation.competitor_id, 'zoho', 'adult', p_provider_request_id, 'sent',
    pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'role', 'Participant', 'email', reservation.recipient_email, 'name', reservation.participant_name, 'status', 'sent')),
    pg_catalog.jsonb_build_object('templateId', reservation.template_id, 'mode', 'email',
      'notes', 'Please review and sign the Mayors Cup participation agreement.'));
  DELETE FROM participation_security.pending_sends r WHERE r.handle_digest = digest;
  RETURN true;
END;
$complete_participation$;

CREATE OR REPLACE FUNCTION public.release_competitor_participation(p_handle text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $release_participation$
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Participation reservation scope denied'; END IF;

  IF p_handle IS NULL OR pg_catalog.length(p_handle) <> 64 OR p_handle COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RETURN false; END IF;

  DELETE FROM participation_security.pending_sends r WHERE r.handle_digest = extensions.digest(p_handle, 'sha256');
  RETURN FOUND;
END;
$release_participation$;

REVOKE ALL ON FUNCTION public.reserve_competitor_participation(text, text, text),
  public.complete_competitor_participation(text, text),
  public.release_competitor_participation(text) FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.reserve_competitor_participation(text, text, text) TO coach_app;
GRANT EXECUTE ON FUNCTION public.complete_competitor_participation(text, text) TO coach_app;
GRANT EXECUTE ON FUNCTION public.release_competitor_participation(text) TO coach_app;
COMMENT ON FUNCTION public.reserve_competitor_participation(text, text, text) IS 'coach-dashboard B3r private participation reservations';
COMMENT ON FUNCTION public.complete_competitor_participation(text, text) IS 'coach-dashboard B3r private participation reservations';
COMMENT ON FUNCTION public.release_competitor_participation(text) IS 'coach-dashboard B3r private participation reservations';

DO $acl$
DECLARE
  routine oid;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  app_role oid := 'coach_app'::regrole;
BEGIN
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_schema_privilege(subject, 'participation_security', 'USAGE,CREATE')
      OR has_any_column_privilege(subject, 'participation_security.pending_sends', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'participation_security.pending_sends', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'A non-owner role can reach participation reservations directly'; END IF;

    FOREACH routine IN ARRAY ARRAY['public.reserve_competitor_participation(text, text, text)'::regprocedure::oid, 'public.complete_competitor_participation(text, text)'::regprocedure::oid, 'public.release_competitor_participation(text)'::regprocedure::oid] LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = app_role)
        OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Participation routine effective ACL differs'; END IF;
    END LOOP;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = ANY(ARRAY['public.reserve_competitor_participation(text, text, text)'::regprocedure::oid, 'public.complete_competitor_participation(text, text)'::regprocedure::oid, 'public.release_competitor_participation(text)'::regprocedure::oid])
      AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, app_role)
        OR (acl.grantee = app_role AND acl.is_grantable))
  ) OR EXISTS (SELECT FROM pg_policy WHERE polrelid = 'participation_security.pending_sends'::regclass)
  THEN RAISE EXCEPTION 'Participation reservation direct ACL or policy differs'; END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
