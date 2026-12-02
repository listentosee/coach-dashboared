-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 20275b8c41387363100e729af56273b271bba3ac5b10c4c48e405fff36a86550
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('game_stats_begin', 'game_stats_finish', 'game_stats_flash_plan')
      AND (NOT COALESCE(p.oid = ANY(ARRAY[to_regprocedure('public.game_stats_begin(uuid, boolean, boolean)'), to_regprocedure('public.game_stats_finish(uuid, uuid, boolean, integer, integer)'), to_regprocedure('public.game_stats_flash_plan(uuid, uuid, text[], uuid[])')]), false)
        OR p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3e scoped game stats sync')
  ) THEN
    RAISE EXCEPTION 'Scoped Game Platform stats migration prerequisites do not match';
  END IF;
END;
$preflight$;

-- The returned handle is separate from the stored primary key. A tagged and
-- domain-separated hash binds the derived key to the optional coach scope.
CREATE OR REPLACE FUNCTION public.game_stats_begin(p_coach_context uuid, p_wave boolean, p_read_history boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $begin_sync$
DECLARE
  run_handle uuid;
  run_id uuid;
  last_completed timestamptz;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app' OR p_wave IS NULL OR p_read_history IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied';
  END IF;
  IF p_coach_context IS NOT NULL THEN
    PERFORM FROM public.profiles coach WHERE coach.id = p_coach_context AND coach.role = 'coach' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied'; END IF;
  END IF;

  run_handle := pg_catalog.gen_random_uuid();
  run_id := pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.convert_to('coach-dashboard/game-stats-run/v1', 'UTF8')
    || pg_catalog.uuid_send(run_handle)
    || CASE WHEN p_coach_context IS NULL THEN pg_catalog.decode('00', 'hex')
      ELSE pg_catalog.decode('01', 'hex') || pg_catalog.uuid_send(p_coach_context) END
  ), 'hex'), 1, 32)::uuid;
  INSERT INTO public.game_platform_sync_runs (id, status, sync_type)
  VALUES (run_id, 'running', CASE WHEN p_wave THEN 'wave' ELSE 'incremental' END)
  ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Game Platform sync unavailable'; END IF;

  IF p_read_history AND NOT p_wave THEN
    SELECT run.completed_at INTO last_completed FROM public.game_platform_sync_runs run
    WHERE run.status = 'completed' AND run.sync_type <> 'wave'
    ORDER BY run.completed_at DESC NULLS FIRST LIMIT 1;
  END IF;
  RETURN pg_catalog.jsonb_build_object('handle', run_handle,
    'lastCompletedAt', pg_catalog.to_char(last_completed AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$begin_sync$;

CREATE OR REPLACE FUNCTION public.game_stats_finish(
  p_run_handle uuid, p_coach_context uuid, p_completed boolean, p_synced integer, p_failed integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $finish_sync$
DECLARE
  run_id uuid;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app' OR p_run_handle IS NULL OR p_completed IS NULL
    OR (p_completed AND (p_synced IS NULL OR p_failed IS NULL OR p_synced < 0 OR p_failed < 0
      OR p_synced::bigint + p_failed::bigint > 1000))
    OR (NOT p_completed AND (p_synced IS NOT NULL OR p_failed IS NOT NULL))
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied';
  END IF;

  run_id := pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.convert_to('coach-dashboard/game-stats-run/v1', 'UTF8')
    || pg_catalog.uuid_send(p_run_handle)
    || CASE WHEN p_coach_context IS NULL THEN pg_catalog.decode('00', 'hex')
      ELSE pg_catalog.decode('01', 'hex') || pg_catalog.uuid_send(p_coach_context) END
  ), 'hex'), 1, 32)::uuid;
  UPDATE public.game_platform_sync_runs run
  SET status = CASE WHEN p_completed THEN 'completed' ELSE 'failed' END,
      completed_at = CASE WHEN p_completed THEN pg_catalog.now() ELSE run.completed_at END,
      competitors_synced = CASE WHEN p_completed THEN p_synced ELSE run.competitors_synced END,
      competitors_failed = CASE WHEN p_completed THEN p_failed ELSE run.competitors_failed END,
      error_message = CASE WHEN p_completed THEN NULL ELSE 'Game Platform sync failed' END
  WHERE run.id = run_id AND run.status = 'running' AND run.sync_type IN ('incremental','wave');

  IF FOUND THEN RETURN true; END IF;
  IF EXISTS (
    SELECT FROM public.game_platform_sync_runs run
    WHERE run.id = run_id AND run.status IN ('completed','failed') AND run.sync_type IN ('incremental','wave')
  ) THEN RETURN false; END IF;
  RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied';
END;
$finish_sync$;

CREATE OR REPLACE FUNCTION public.game_stats_flash_plan(
  p_run_handle uuid, p_coach_context uuid, p_event_names text[], p_competitor_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $flash_plan$
DECLARE
  run_id uuid;
  admitted integer;
  persisted_synced_ids text[];
  has_new_event boolean;
  missing_indexes jsonb;
  event_name_count integer;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app' OR p_run_handle IS NULL OR p_event_names IS NULL OR p_competitor_ids IS NULL
    OR COALESCE(pg_catalog.array_ndims(p_event_names), 1) <> 1
    OR COALESCE(pg_catalog.array_ndims(p_competitor_ids), 1) <> 1
    OR pg_catalog.cardinality(p_event_names) > 1000 OR pg_catalog.cardinality(p_competitor_ids) > 1000
    OR EXISTS (SELECT FROM pg_catalog.unnest(p_event_names) names(name)
      WHERE names.name IS NULL OR pg_catalog.octet_length(names.name) NOT BETWEEN 1 AND 1024)
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied';
  END IF;

  run_id := pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(
    pg_catalog.convert_to('coach-dashboard/game-stats-run/v1', 'UTF8')
    || pg_catalog.uuid_send(p_run_handle)
    || CASE WHEN p_coach_context IS NULL THEN pg_catalog.decode('00', 'hex')
      ELSE pg_catalog.decode('01', 'hex') || pg_catalog.uuid_send(p_coach_context) END
  ), 'hex'), 1, 32)::uuid;
  PERFORM FROM public.game_platform_sync_runs run
  WHERE run.id = run_id AND run.status = 'running' AND run.sync_type IN ('incremental','wave')
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied'; END IF;
  IF p_coach_context IS NOT NULL THEN
    PERFORM FROM public.profiles coach WHERE coach.id = p_coach_context AND coach.role = 'coach' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied'; END IF;
  END IF;

  -- Resolve provider IDs from the current checked roster, in caller input
  -- order. An unlinked competitor contributes no missing index.
  SELECT count(competitor.id),
    pg_catalog.array_agg(NULLIF(competitor.game_platform_id, '') ORDER BY requested.ordinality)
  INTO admitted, persisted_synced_ids
  FROM pg_catalog.unnest(p_competitor_ids) WITH ORDINALITY requested(id, ordinality)
  JOIN public.competitors competitor ON competitor.id = requested.id
    AND (p_coach_context IS NULL OR competitor.coach_id = p_coach_context);
  IF admitted <> pg_catalog.cardinality(p_competitor_ids) THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game Platform sync scope denied'; END IF;

  event_name_count := pg_catalog.cardinality(p_event_names);
  IF event_name_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object('hasNewEvent', false, 'missingIndexes', '[]'::jsonb);
  END IF;

  SELECT EXISTS (
    SELECT FROM pg_catalog.unnest(p_event_names) names(name) WHERE NOT EXISTS (
      SELECT FROM public.game_platform_flash_ctf_events event WHERE event.flash_ctf_name = names.name
    )
  ) INTO has_new_event;
  IF has_new_event THEN
    RETURN pg_catalog.jsonb_build_object('hasNewEvent', true, 'missingIndexes', '[]'::jsonb);
  END IF;

  -- Count every stored event, not only the sentinel names. The comparison
  -- uses the original name count, including duplicates.
  WITH counts AS (
    SELECT event.synced_user_id, count(*) AS total FROM public.game_platform_flash_ctf_events event
    WHERE event.synced_user_id = ANY(persisted_synced_ids)
    GROUP BY event.synced_user_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(requested.ordinality - 1 ORDER BY requested.ordinality), '[]'::jsonb)
  INTO missing_indexes
  FROM pg_catalog.unnest(persisted_synced_ids) WITH ORDINALITY requested(synced_id, ordinality)
  LEFT JOIN counts ON counts.synced_user_id = requested.synced_id
  WHERE requested.synced_id IS NOT NULL AND COALESCE(counts.total, 0) < event_name_count;

  RETURN pg_catalog.jsonb_build_object('hasNewEvent', false, 'missingIndexes', missing_indexes);
END;
$flash_plan$;

REVOKE ALL ON FUNCTION public.game_stats_begin(uuid, boolean, boolean)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.game_stats_begin(uuid, boolean, boolean) TO coach_app;
COMMENT ON FUNCTION public.game_stats_begin(uuid, boolean, boolean) IS 'coach-dashboard B3e scoped game stats sync';

REVOKE ALL ON FUNCTION public.game_stats_finish(uuid, uuid, boolean, integer, integer)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.game_stats_finish(uuid, uuid, boolean, integer, integer) TO coach_app;
COMMENT ON FUNCTION public.game_stats_finish(uuid, uuid, boolean, integer, integer) IS 'coach-dashboard B3e scoped game stats sync';

REVOKE ALL ON FUNCTION public.game_stats_flash_plan(uuid, uuid, text[], uuid[])
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.game_stats_flash_plan(uuid, uuid, text[], uuid[]) TO coach_app;
COMMENT ON FUNCTION public.game_stats_flash_plan(uuid, uuid, text[], uuid[]) IS 'coach-dashboard B3e scoped game stats sync';

DO $acl$
DECLARE
  signature regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  worker_role oid := 'coach_app'::regrole;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.game_stats_begin(uuid, boolean, boolean)'::regprocedure,
    'public.game_stats_finish(uuid, uuid, boolean, integer, integer)'::regprocedure,
    'public.game_stats_flash_plan(uuid, uuid, text[], uuid[])'::regprocedure
  ] LOOP
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = signature AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, worker_role)
        OR (acl.grantee = worker_role AND acl.is_grantable))
    ) THEN
      RAISE EXCEPTION 'Scoped Game Platform stats direct ACL does not match';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
      'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
      'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
      IF has_function_privilege(subject, signature, 'EXECUTE') IS DISTINCT FROM (subject = worker_role)
        OR has_function_privilege(subject, signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Scoped Game Platform stats effective ACL does not match';
      END IF;
    END LOOP;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
