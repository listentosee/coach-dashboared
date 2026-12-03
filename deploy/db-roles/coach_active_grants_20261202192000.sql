-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 6454feb8bcdcfe458b7990f618f7f74cf400ba29934fcffee10ac52746f5df61
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.run_season_archive(text, boolean)')
      AND p.proowner = 'postgres'::regrole AND p.prokind = 'f' AND p.prosecdef
      AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype AND NOT p.proretset
      AND p.pronargdefaults = 1 AND p.proargnames = ARRAY['p_season_label', 'p_dry_run']
      AND p.proconfig = ARRAY['search_path=public, student_archive']
      AND EXISTS (
        SELECT FROM pg_class audit
        WHERE audit.oid = to_regclass('public.activity_logs')
          AND audit.relowner = 'postgres'::regrole AND audit.relrowsecurity
          AND (SELECT count(*) FROM pg_attribute a
            WHERE a.attrelid = audit.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
              AND (a.attname, a.atttypid) IN (('user_id', 'uuid'::regtype), ('action', 'text'::regtype),
                ('entity_type', 'text'::regtype), ('metadata', 'jsonb'::regtype))) = 4
      )
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'admin_run_season_archive'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.admin_run_season_archive(uuid, text, boolean)')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3i scoped season archive')
  ) THEN
    RAISE EXCEPTION 'Scoped season archive migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_run_season_archive(
  p_actor uuid, p_season_label text, p_dry_run boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $run_admin_archive$
DECLARE
  prior_subject text;
  prior_uid uuid;
  dry_run constant boolean := p_dry_run IS DISTINCT FROM false;
  count_keys constant text[] := ARRAY['competitors', 'agreements', 'teams', 'team_members',
    'game_platform_profiles', 'game_platform_stats', 'game_platform_challenge_solves',
    'game_platform_flash_ctf_events', 'competitor_certificates', 'survey_results',
    'competitor_announcement_recipients'];
  result jsonb;
  archive_counts jsonb;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Season archive admin scope denied';
  END IF;

  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Season archive admin scope denied';
  END IF;

  IF p_season_label IS NULL OR btrim(p_season_label) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid archive season label';
  END IF;

  -- The legacy sweep uses auth.uid() only for snapshots.archived_by.
  prior_subject := current_setting('request.jwt.claim.sub', true);
  prior_uid := auth.uid();
  PERFORM set_config('request.jwt.claim.sub', p_actor::text, true);
  IF auth.uid() IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'Season archive actor binding unavailable';
  END IF;

  result := public.run_season_archive(p_season_label, dry_run);

  PERFORM set_config('request.jwt.claim.sub', COALESCE(prior_subject, ''), true);
  IF auth.uid() IS DISTINCT FROM prior_uid THEN
    RAISE EXCEPTION 'Season archive identity restoration failed';
  END IF;

  archive_counts := result -> 'counts';
  IF result -> 'dry_run' IS DISTINCT FROM to_jsonb(dry_run)
    OR result ->> 'season_label' IS DISTINCT FROM p_season_label
    OR jsonb_typeof(archive_counts) IS DISTINCT FROM 'object'
  THEN
    RAISE EXCEPTION 'Season archive report invalid';
  END IF;
  IF NOT (archive_counts ?& count_keys) OR archive_counts - count_keys <> '{}'::jsonb
    OR EXISTS (SELECT FROM jsonb_each(archive_counts) AS entry WHERE jsonb_typeof(entry.value) <> 'number')
  THEN
    RAISE EXCEPTION 'Season archive aggregate counts invalid';
  END IF;

  INSERT INTO public.activity_logs (user_id, action, entity_type, metadata)
  VALUES (p_actor, 'student_archive_run', 'student_archive',
    jsonb_build_object('seasonLabel', p_season_label, 'dryRun', dry_run, 'counts', archive_counts));

  RETURN result;
END;
$run_admin_archive$;

REVOKE ALL ON FUNCTION public.admin_run_season_archive(uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_run_season_archive(uuid, text, boolean) TO coach_admin;
COMMENT ON FUNCTION public.admin_run_season_archive(uuid, text, boolean) IS 'coach-dashboard B3i scoped season archive';

DO $acl$
DECLARE
  routine regprocedure := 'public.admin_run_season_archive(uuid, text, boolean)'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  admin_role oid := 'coach_admin'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, admin_role)
      OR (acl.grantee = admin_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped season archive direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = admin_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped season archive effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
