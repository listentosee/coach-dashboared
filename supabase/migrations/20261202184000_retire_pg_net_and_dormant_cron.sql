BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  net_extension pg_catalog.pg_extension%ROWTYPE;
  retired_signatures constant text[] := ARRAY[
    'public.job_queue_health()',
    'public.create_cron_job(text,text,text,jsonb,integer)',
    'public.get_cron_job_runs(integer)',
    'public.get_cron_jobs()',
    'public.toggle_cron_job(text,boolean)',
    'public.update_cron_schedule(text,text)'
  ];
  retired_names constant text[] := ARRAY[
    'job_queue_health', 'create_cron_job', 'get_cron_job_runs',
    'get_cron_jobs', 'toggle_cron_job', 'update_cron_schedule'
  ];
  retired_oids oid[];
  dependency_marker constant text :=
    '\m(net|cron)"?[[:space:]]*[.]|'
    '\m(http_request_queue|_http_response|http_get|http_post|http_delete|'
    '_http_collect_response|http_collect_response|_await_response|job_queue_health|'
    'create_cron_job|get_cron_job_runs|get_cron_jobs|toggle_cron_job|update_cron_schedule)\M';
  blocker regprocedure;
  relation_id regclass;
BEGIN
  IF current_user <> 'postgres' OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Retirement requires the postgres migration role and READ COMMITTED';
  END IF;

  IF EXISTS (SELECT FROM pg_catalog.pg_extension WHERE extname = 'pg_cron')
    OR pg_catalog.to_regclass('cron.job') IS NOT NULL
  THEN
    RAISE EXCEPTION 'Retirement refused because pg_cron or its job relation is present';
  END IF;

  SELECT ARRAY(
    SELECT oid FROM (
      SELECT pg_catalog.to_regprocedure(signature)::oid AS oid
      FROM pg_catalog.unnest(retired_signatures) AS signature
    ) resolved WHERE oid IS NOT NULL
  ) INTO retired_oids;

  SELECT p.oid::regprocedure INTO blocker
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_catalog.pg_language l ON l.oid = p.prolang
  WHERE n.nspname = 'public' AND p.proname = ANY (retired_names)
    AND (p.oid <> ALL (retired_oids) OR p.proowner <> 'postgres'::regrole
      OR p.prokind <> 'f' OR NOT p.prosecdef OR l.lanname <> 'plpgsql')
  ORDER BY p.oid
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Retirement refused because a legacy routine differs from the reviewed identity: %', blocker;
  END IF;

  SELECT * INTO net_extension FROM pg_catalog.pg_extension WHERE extname = 'pg_net';

  -- A disabled webhook could be re-enabled after retirement. Check all attachments.
  IF EXISTS (
    SELECT FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE NOT t.tgisinternal
      AND (n.nspname IN ('supabase_functions', 'net') OR p.prosrc ~* dependency_marker)
  ) THEN
    RAISE EXCEPTION 'Retirement refused because a database webhook trigger remains';
  END IF;

  -- SQL-language catalog dependencies also block RESTRICT. PL/pgSQL bodies can
  -- name objects without a catalog dependency, so check the reviewed markers.
  -- Keep the provider event handlers and the unattached managed preview webhook helper.
  SELECT p.oid::regprocedure INTO blocker
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
    AND p.oid <> ALL (retired_oids)
    AND (p.prosrc ~* dependency_marker
      OR EXISTS (
        SELECT FROM pg_catalog.unnest(p.proconfig) AS setting
        WHERE setting LIKE 'search_path=%' AND setting ~* '\m(net|cron)\M'
      ))
    AND NOT EXISTS (
      SELECT FROM pg_catalog.pg_depend d
      WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid
        AND d.refclassid = 'pg_catalog.pg_extension'::regclass
        AND d.refobjid = net_extension.oid AND d.deptype = 'e'
    )
    AND NOT (
      n.nspname = 'extensions' AND p.proowner = 'supabase_admin'::regrole
      AND p.pronargs = 0 AND NOT p.prosecdef
      AND p.prorettype = 'pg_catalog.event_trigger'::regtype
      AND EXISTS (
        SELECT FROM pg_catalog.pg_event_trigger e
        WHERE e.evtfoid = p.oid AND e.evtowner = p.proowner
          AND (e.evtname, p.proname) IN (
            ('issue_pg_net_access', 'grant_pg_net_access'),
            ('issue_pg_cron_access', 'grant_pg_cron_access')
          )
      )
    )
    AND NOT (
      n.nspname = 'supabase_functions' AND n.nspowner = 'supabase_admin'::regrole
      AND p.proname = 'http_request' AND p.pronargs = 0 AND p.prokind = 'f'
      AND p.prorettype = 'pg_catalog.trigger'::regtype AND p.prosecdef
      AND p.prolang = (SELECT oid FROM pg_catalog.pg_language WHERE lanname = 'plpgsql')
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'supabase_functions_admin'
      AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=supabase_functions']
    )
  ORDER BY p.oid
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Retirement refused because an unreviewed routine references net or cron: %', blocker;
  END IF;

  IF net_extension.oid IS NULL THEN
    RETURN;
  END IF;

  IF net_extension.extowner NOT IN ('postgres'::regrole, 'supabase_admin'::regrole) THEN
    RAISE EXCEPTION 'Retirement refused because pg_net has an unexpected owner';
  END IF;

  FOREACH relation_id IN ARRAY ARRAY[
    pg_catalog.to_regclass('net.http_request_queue'),
    pg_catalog.to_regclass('net._http_response')
  ] LOOP
    IF NOT EXISTS (
      SELECT FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_depend d ON d.objid = c.oid
      WHERE c.oid = relation_id AND c.relkind = 'r'
        AND c.relowner = net_extension.extowner
        AND d.classid = 'pg_catalog.pg_class'::regclass AND d.objsubid = 0
        AND d.refclassid = 'pg_catalog.pg_extension'::regclass
        AND d.refobjid = net_extension.oid AND d.refobjsubid = 0 AND d.deptype = 'e'
    ) THEN
      RAISE EXCEPTION 'Retirement requires both extension-owned pg_net HTTP tables';
    END IF;
  END LOOP;

  -- RESTRICT protects dependents outside the extension. Its own members
  -- would be removed, so reject an unexpected member before the drop.
  IF EXISTS (
    SELECT FROM pg_catalog.pg_depend d
    CROSS JOIN LATERAL pg_catalog.pg_identify_object(d.classid, d.objid, d.objsubid) AS member
    WHERE d.refclassid = 'pg_catalog.pg_extension'::regclass
      AND d.refobjid = net_extension.oid AND d.deptype = 'e'
      AND (
        (d.classid = 'pg_catalog.pg_namespace'::regclass
          AND d.objid = pg_catalog.to_regnamespace('net'))
        OR (member.schema = 'net' AND d.classid IN ('pg_catalog.pg_proc'::regclass, 'pg_catalog.pg_type'::regclass))
        OR (member.schema = 'net' AND d.classid = 'pg_catalog.pg_class'::regclass AND d.objsubid = 0
          AND COALESCE(d.objid = ANY (ARRAY[
            pg_catalog.to_regclass('net.http_request_queue'),
            pg_catalog.to_regclass('net._http_response'),
            pg_catalog.to_regclass('net.http_request_queue_id_seq')
          ]), false))
        ) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'Retirement refused because pg_net has an unexpected extension member';
  END IF;

  -- Keep the request queue first so enqueues cannot race the response check.
  -- Hold both locks until the drop commits and read presence, never contents.
  LOCK TABLE net.http_request_queue IN ACCESS EXCLUSIVE MODE;
  LOCK TABLE net._http_response IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM net.http_request_queue) THEN
    RAISE EXCEPTION 'Retirement refused because pg_net requests are queued';
  END IF;
  IF EXISTS (SELECT FROM net._http_response) THEN
    RAISE EXCEPTION 'Retirement refused because pg_net responses remain';
  END IF;
END;
$preflight$;

DROP FUNCTION IF EXISTS public.job_queue_health() RESTRICT;
DROP FUNCTION IF EXISTS public.create_cron_job(text, text, text, jsonb, integer) RESTRICT;
DROP FUNCTION IF EXISTS public.get_cron_job_runs(integer) RESTRICT;
DROP FUNCTION IF EXISTS public.get_cron_jobs() RESTRICT;
DROP FUNCTION IF EXISTS public.toggle_cron_job(text, boolean) RESTRICT;
DROP FUNCTION IF EXISTS public.update_cron_schedule(text, text) RESTRICT;
DROP EXTENSION IF EXISTS pg_net RESTRICT;

-- Per-schema defaults add privileges to the global baseline. Remove the built-in
-- PUBLIC EXECUTE from new functions created by the migration role.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- B3x carried ambient EXECUTE forward while we reviewed the callers. No
-- scoped workload uses these exact signatures. Session and service grants stay in place.
REVOKE EXECUTE ON FUNCTION
  public.check_team_size(),
  public.enforce_same_conversation(),
  public.fetch_unread_alert_candidates(integer,uuid,boolean,text[]),
  public.generate_profile_update_token(),
  public.handle_new_user(),
  public.is_admin(uuid),
  public.job_queue_cleanup(interval),
  public.job_queue_enqueue(text,jsonb,timestamptz,integer),
  public.mark_unread_alert_sent(uuid,integer),
  public.set_job_queue_settings_updated_at(),
  public.set_job_queue_updated_at(),
  public.set_profile_update_token_with_expiry(),
  public.update_game_platform_sync_state_timestamp(),
  public.update_message_drafts_updated_at(),
  public.update_message_user_state_updated_at(),
  public.update_thread_stats(),
  public.update_updated_at_column()
FROM coach_app, coach_admin, coach_ingress;

DO $retirement$
BEGIN
  IF pg_catalog.to_regnamespace('net') IS NOT NULL THEN
    RAISE EXCEPTION 'Retirement left a net schema that needs separate review';
  END IF;
END;
$retirement$;

COMMIT;
