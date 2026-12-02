-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: e9a64de77fb0d226b5cb0db2e0cd05a8a4feba6cf3b08d0659e5b4aa4f8311ee
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('announcement_admin_save_draft', 'announcement_admin_delete_draft', 'announcement_admin_history_stats')
      AND (NOT COALESCE(p.oid = ANY(ARRAY[to_regprocedure('public.announcement_admin_save_draft(uuid, uuid, text, text, text)'), to_regprocedure('public.announcement_admin_delete_draft(uuid, uuid)'), to_regprocedure('public.announcement_admin_history_stats(uuid, uuid[])')]), false)
        OR p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3f scoped admin announcement mailer')
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_campaign_stats(uuid)')
      AND p.proowner = 'postgres'::regrole AND p.prokind = 'f' AND p.prosecdef AND p.proretset
      AND p.provolatile = 's' AND p.prorettype = 'record'::regtype
      AND p.proargnames = ARRAY['p_campaign_id', 'total_recipients', 'total_unconfirmed', 'total_delivered',
        'total_bounced', 'total_dropped', 'total_blocked', 'total_skipped', 'total_opened', 'total_clicked']
  ) THEN
    RAISE EXCEPTION 'Scoped announcement mailer migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.announcement_admin_save_draft(
  p_actor uuid, p_draft_id uuid, p_subject text, p_body_markdown text, p_body_html text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $save_draft$
DECLARE
  saved_id uuid;
  saved_subject text;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;

  IF p_subject IS NULL OR p_subject = '' OR p_body_markdown IS NULL OR p_body_markdown = '' OR p_body_html IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;

  IF p_draft_id IS NULL THEN
    INSERT INTO public.competitor_announcement_campaigns (subject, body_markdown, body_html, created_by, status)
    VALUES (p_subject, p_body_markdown, p_body_html, p_actor, 'draft')
    RETURNING id, subject INTO saved_id, saved_subject;
  ELSE
    UPDATE public.competitor_announcement_campaigns
    SET subject = p_subject, body_markdown = p_body_markdown, body_html = p_body_html
    WHERE id = p_draft_id AND status = 'draft'
    RETURNING id, subject INTO saved_id, saved_subject;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;
  RETURN pg_catalog.jsonb_build_object('id', saved_id, 'subject', saved_subject);
END;
$save_draft$;

CREATE OR REPLACE FUNCTION public.announcement_admin_delete_draft(p_actor uuid, p_draft_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $delete_draft$
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;

  IF p_draft_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;
  DELETE FROM public.competitor_announcement_campaigns WHERE id = p_draft_id AND status = 'draft';
  RETURN true;
END;
$delete_draft$;

CREATE OR REPLACE FUNCTION public.announcement_admin_history_stats(p_actor uuid, p_campaign_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $history_stats$
DECLARE
  campaign_count integer := pg_catalog.cardinality(p_campaign_ids);
  result jsonb;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;

  IF campaign_count IS NULL OR campaign_count > 50 OR pg_catalog.array_ndims(p_campaign_ids) > 1 THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;

  WITH admitted AS MATERIALIZED (
    SELECT requested.id, requested.ordinality
    FROM pg_catalog.unnest(p_campaign_ids) WITH ORDINALITY AS requested(id, ordinality)
    JOIN public.competitor_announcement_campaigns campaign ON campaign.id = requested.id AND campaign.status <> 'draft'
  )
  SELECT CASE WHEN (SELECT count(DISTINCT admitted.id) FROM admitted) = campaign_count THEN (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'campaign_id', campaign.id,
      'total_recipients', stats.total_recipients,
      'total_unconfirmed', stats.total_unconfirmed,
      'total_delivered', stats.total_delivered,
      'total_bounced', stats.total_bounced,
      'total_dropped', stats.total_dropped,
      'total_blocked', stats.total_blocked,
      'total_skipped', stats.total_skipped,
      'total_opened', stats.total_opened,
      'total_clicked', stats.total_clicked
    ) ORDER BY campaign.ordinality), '[]'::jsonb)
    FROM admitted campaign
    CROSS JOIN LATERAL public.get_campaign_stats(campaign.id) AS stats
  ) END INTO result;
  IF result IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Announcement admin scope denied';
  END IF;
  RETURN result;
END;
$history_stats$;

REVOKE ALL ON FUNCTION public.announcement_admin_save_draft(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.announcement_admin_save_draft(uuid, uuid, text, text, text) TO coach_admin;
COMMENT ON FUNCTION public.announcement_admin_save_draft(uuid, uuid, text, text, text) IS 'coach-dashboard B3f scoped admin announcement mailer';

REVOKE ALL ON FUNCTION public.announcement_admin_delete_draft(uuid, uuid)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.announcement_admin_delete_draft(uuid, uuid) TO coach_admin;
COMMENT ON FUNCTION public.announcement_admin_delete_draft(uuid, uuid) IS 'coach-dashboard B3f scoped admin announcement mailer';

REVOKE ALL ON FUNCTION public.announcement_admin_history_stats(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.announcement_admin_history_stats(uuid, uuid[]) TO coach_admin;
COMMENT ON FUNCTION public.announcement_admin_history_stats(uuid, uuid[]) IS 'coach-dashboard B3f scoped admin announcement mailer';

DO $acl$
DECLARE
  signature regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  admin_role oid := 'coach_admin'::regrole;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.announcement_admin_save_draft(uuid, uuid, text, text, text)'::regprocedure,
    'public.announcement_admin_delete_draft(uuid, uuid)'::regprocedure,
    'public.announcement_admin_history_stats(uuid, uuid[])'::regprocedure
  ] LOOP
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = signature AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, admin_role)
        OR (acl.grantee = admin_role AND acl.is_grantable))
    ) THEN
      RAISE EXCEPTION 'Scoped announcement mailer direct ACL does not match';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
      'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
      'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
      IF has_function_privilege(subject, signature, 'EXECUTE') IS DISTINCT FROM (subject = admin_role)
        OR has_function_privilege(subject, signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Scoped announcement mailer effective ACL does not match';
      END IF;
    END LOOP;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
