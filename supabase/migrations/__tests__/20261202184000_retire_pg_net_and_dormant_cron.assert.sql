\set ON_ERROR_STOP on
BEGIN READ ONLY;

DO $retired$
DECLARE
  signature text;
  routine_id regprocedure;
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_extension WHERE extname IN ('pg_net', 'pg_cron'))
    OR pg_catalog.to_regnamespace('net') IS NOT NULL
  THEN
    RAISE EXCEPTION 'Retirement drift: pg_net, the net schema, or pg_cron is present';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'job_queue_health', 'create_cron_job', 'get_cron_job_runs',
        'get_cron_jobs', 'toggle_cron_job', 'update_cron_schedule'
      )
  ) THEN
    RAISE EXCEPTION 'Retirement drift: a retired public routine name is present';
  END IF;

  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_event_trigger e
    JOIN pg_catalog.pg_proc p ON p.oid = e.evtfoid
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE e.evtname = 'issue_pg_net_access'
      AND e.evtenabled <> 'D'
      AND n.nspname = 'extensions'
      AND p.proname = 'grant_pg_net_access'
      AND p.proowner = 'supabase_admin'::regrole
      AND e.evtowner = p.proowner
      AND NOT p.prosecdef
      AND p.pronargs = 0
  ) THEN
    RAISE EXCEPTION 'Retirement drift: the managed pg_net event trigger is missing or altered';
  END IF;

  IF NOT EXISTS (
    SELECT
    FROM pg_catalog.pg_default_acl d
    CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) a
    WHERE d.defaclrole = 'postgres'::regrole AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f'
    GROUP BY d.oid
    HAVING count(*) = 1 AND bool_and(
      a.grantor = d.defaclrole AND a.grantee = d.defaclrole
      AND a.privilege_type = 'EXECUTE' AND NOT a.is_grantable
    )
  ) THEN
    RAISE EXCEPTION 'Retirement drift: the postgres global function default is not owner-only';
  END IF;

  FOREACH signature IN ARRAY ARRAY[
    'public.check_team_size()',
    'public.enforce_same_conversation()',
    'public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])',
    'public.generate_profile_update_token()',
    'public.handle_new_user()',
    'public.is_admin(uuid)',
    'public.job_queue_cleanup(interval)',
    'public.job_queue_enqueue(text,jsonb,timestamptz,integer)',
    'public.mark_unread_alert_sent(uuid,integer)',
    'public.set_job_queue_settings_updated_at()',
    'public.set_job_queue_updated_at()',
    'public.set_profile_update_token_with_expiry()',
    'public.update_game_platform_sync_state_timestamp()',
    'public.update_message_drafts_updated_at()',
    'public.update_message_user_state_updated_at()',
    'public.update_thread_stats()',
    'public.update_updated_at_column()'
  ] LOOP
    routine_id := pg_catalog.to_regprocedure(signature);
    IF routine_id IS NULL THEN
      RAISE EXCEPTION 'Retirement drift: expected legacy routine is missing: %', signature;
    END IF;
    IF EXISTS (
      SELECT FROM pg_catalog.unnest(ARRAY['coach_app', 'coach_admin', 'coach_ingress']) AS workload(role_name)
      WHERE pg_catalog.has_function_privilege(workload.role_name, routine_id, 'EXECUTE')
    ) THEN
      RAISE EXCEPTION 'Retirement drift: a workload retains EXECUTE on %', signature;
    END IF;
  END LOOP;

  IF pg_catalog.to_regclass('public.job_queue') IS NULL
    OR pg_catalog.to_regclass('public.job_queue_settings') IS NULL
    OR pg_catalog.to_regclass('public.job_worker_runs') IS NULL
  THEN
    RAISE EXCEPTION 'Retirement drift: active job queue or worker telemetry is missing';
  END IF;
END;
$retired$;

ROLLBACK;
