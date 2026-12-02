-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 8ff7fa62059e1645a1aeea1c88730c30dff1b8170a29a150c61dd7ddc7e84326
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR to_regrole('coach_app') IS NULL OR to_regrole('coach_admin') IS NULL
    OR to_regprocedure('public.job_queue_claim(integer, interval)') IS NULL
    OR to_regprocedure('public.job_queue_mark_succeeded(uuid, jsonb)') IS NULL
    OR to_regprocedure('public.job_queue_mark_failed(uuid, text, integer)') IS NULL
    OR (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relrowsecurity
          AND c.relname IN ('job_queue_settings', 'job_worker_runs')) <> 2
  THEN
    RAISE EXCEPTION 'Scoped job worker prerequisites do not match';
  END IF;
  IF EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('job_worker_claim', 'job_worker_succeed', 'job_worker_fail', 'job_worker_prune_succeeded')
      AND (p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3a scoped job worker operation')
  ) THEN
    RAISE EXCEPTION 'Unexpected pre-existing job worker routine';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.job_worker_claim(p_limit integer)
RETURNS SETOF public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $claim$
DECLARE
  enabled boolean;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid job worker claim limit';
  END IF;

  SELECT processing_enabled INTO enabled
  FROM public.job_queue_settings WHERE id = 1 FOR SHARE;
  IF enabled IS DISTINCT FROM true THEN RETURN; END IF;

  RETURN QUERY SELECT * FROM public.job_queue_claim(p_limit, interval '30 minutes');
END;
$claim$;

-- The legacy settlement routines use unqualified job_queue references.
-- Pin these wrappers to trusted schemas with the temporary schema last.
CREATE OR REPLACE FUNCTION public.job_worker_succeed(p_job_id uuid, p_attempts integer, p_output jsonb)
RETURNS public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $succeed$
BEGIN
  PERFORM 1 FROM public.job_queue WHERE id = p_job_id AND status = 'running' AND attempts = p_attempts
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Job claim is no longer active';
  END IF;
  RETURN public.job_queue_mark_succeeded(p_job_id, p_output);
END;
$succeed$;

CREATE OR REPLACE FUNCTION public.job_worker_fail(p_job_id uuid, p_attempts integer, p_error text, p_retry_in_ms integer)
RETURNS public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fail$
BEGIN
  PERFORM 1 FROM public.job_queue WHERE id = p_job_id AND status = 'running' AND attempts = p_attempts
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Job claim is no longer active';
  END IF;
  RETURN public.job_queue_mark_failed(p_job_id, p_error, p_retry_in_ms);
END;
$fail$;

CREATE OR REPLACE FUNCTION public.job_worker_prune_succeeded(p_job_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $prune$
BEGIN
  DELETE FROM public.job_queue
  WHERE id = p_job_id AND status = 'succeeded' AND is_recurring = false;
  RETURN FOUND;
END;
$prune$;

-- Preserve legacy policy expressions and commands while keeping them out
-- of the new roles' permissive policy evaluation.
ALTER POLICY job_queue_settings_admin ON public.job_queue_settings TO authenticated;
ALTER POLICY job_queue_settings_service_role ON public.job_queue_settings TO service_role;
ALTER POLICY job_worker_runs_admin_read ON public.job_worker_runs TO authenticated;
ALTER POLICY job_worker_runs_service_role_full ON public.job_worker_runs TO service_role;

GRANT SELECT (id, paused_reason, processing_enabled) ON TABLE public.job_queue_settings TO coach_app;
DROP POLICY IF EXISTS job_queue_settings_coach_app_select ON public.job_queue_settings;
CREATE POLICY job_queue_settings_coach_app_select ON public.job_queue_settings FOR SELECT TO coach_app USING (id = 1);

GRANT INSERT (http_method, source, started_at, user_agent) ON TABLE public.job_worker_runs TO coach_admin;
DROP POLICY IF EXISTS job_worker_runs_coach_admin_insert ON public.job_worker_runs;
CREATE POLICY job_worker_runs_coach_admin_insert ON public.job_worker_runs FOR INSERT TO coach_admin WITH CHECK (source = 'admin_manual');

GRANT SELECT (id) ON TABLE public.job_worker_runs TO coach_admin;
DROP POLICY IF EXISTS job_worker_runs_coach_admin_select ON public.job_worker_runs;
CREATE POLICY job_worker_runs_coach_admin_select ON public.job_worker_runs FOR SELECT TO coach_admin USING (source = 'admin_manual');

GRANT UPDATE (completed_at, error_message, failed, message, processed, results, status, succeeded) ON TABLE public.job_worker_runs TO coach_admin;
DROP POLICY IF EXISTS job_worker_runs_coach_admin_update ON public.job_worker_runs;
CREATE POLICY job_worker_runs_coach_admin_update ON public.job_worker_runs FOR UPDATE TO coach_admin USING (source = 'admin_manual') WITH CHECK (source = 'admin_manual');

GRANT INSERT (http_method, source, started_at, user_agent) ON TABLE public.job_worker_runs TO coach_app;
DROP POLICY IF EXISTS job_worker_runs_coach_app_insert ON public.job_worker_runs;
CREATE POLICY job_worker_runs_coach_app_insert ON public.job_worker_runs FOR INSERT TO coach_app WITH CHECK (source = 'vercel_cron_secret');

GRANT SELECT (id) ON TABLE public.job_worker_runs TO coach_app;
DROP POLICY IF EXISTS job_worker_runs_coach_app_select ON public.job_worker_runs;
CREATE POLICY job_worker_runs_coach_app_select ON public.job_worker_runs FOR SELECT TO coach_app USING (source = 'vercel_cron_secret');

GRANT UPDATE (completed_at, error_message, failed, message, processed, results, status, succeeded) ON TABLE public.job_worker_runs TO coach_app;
DROP POLICY IF EXISTS job_worker_runs_coach_app_update ON public.job_worker_runs;
CREATE POLICY job_worker_runs_coach_app_update ON public.job_worker_runs FOR UPDATE TO coach_app USING (source = 'vercel_cron_secret') WITH CHECK (source = 'vercel_cron_secret');

REVOKE ALL ON FUNCTION public.job_worker_claim(integer) FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION public.job_worker_claim(integer) TO coach_app;
COMMENT ON FUNCTION public.job_worker_claim(integer) IS 'coach-dashboard B3a scoped job worker operation';

REVOKE ALL ON FUNCTION public.job_worker_fail(uuid, integer, text, integer) FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION public.job_worker_fail(uuid, integer, text, integer) TO coach_app;
COMMENT ON FUNCTION public.job_worker_fail(uuid, integer, text, integer) IS 'coach-dashboard B3a scoped job worker operation';

REVOKE ALL ON FUNCTION public.job_worker_prune_succeeded(uuid) FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION public.job_worker_prune_succeeded(uuid) TO coach_app;
COMMENT ON FUNCTION public.job_worker_prune_succeeded(uuid) IS 'coach-dashboard B3a scoped job worker operation';

REVOKE ALL ON FUNCTION public.job_worker_succeed(uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_admin, coach_app, coach_ingress;
GRANT EXECUTE ON FUNCTION public.job_worker_succeed(uuid, integer, jsonb) TO coach_app;
COMMENT ON FUNCTION public.job_worker_succeed(uuid, integer, jsonb) IS 'coach-dashboard B3a scoped job worker operation';

DO $exact_rpc_acl$
DECLARE
  signature regprocedure;
  owner_role oid := 'postgres'::regrole;
  worker_role oid := 'coach_app'::regrole;
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('job_worker_claim', 'job_worker_succeed', 'job_worker_fail', 'job_worker_prune_succeeded')) <> 4 THEN
    RAISE EXCEPTION 'Unexpected scoped job worker routine overload';
  END IF;
  FOREACH signature IN ARRAY ARRAY[
    'public.job_worker_claim(integer)'::regprocedure,
    'public.job_worker_fail(uuid, integer, text, integer)'::regprocedure,
    'public.job_worker_prune_succeeded(uuid)'::regprocedure,
    'public.job_worker_succeed(uuid, integer, jsonb)'::regprocedure
  ] LOOP
    IF NOT has_function_privilege(worker_role, signature, 'EXECUTE')
      OR has_function_privilege(worker_role, signature, 'EXECUTE WITH GRANT OPTION')
      OR EXISTS (
        SELECT FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
        WHERE p.oid = signature AND (
          acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, worker_role)
          OR (acl.grantee = worker_role AND acl.is_grantable)
        )
      ) THEN
      RAISE EXCEPTION 'Scoped job worker routine ACL does not match';
    END IF;
  END LOOP;
END;
$exact_rpc_acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
