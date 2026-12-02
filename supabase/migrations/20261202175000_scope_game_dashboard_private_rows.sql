-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 47fc3ab0a316b0b6e491a59f5775b5ea48d236a4e7ee1d2808bdf24aa26ce2ed
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname = 'game_dashboard_private_rows'
      AND (p.oid IS DISTINCT FROM to_regprocedure('public.game_dashboard_private_rows(uuid, uuid, uuid[], text[])')
        OR p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3b scoped dashboard projection')
  ) THEN
    RAISE EXCEPTION 'Scoped dashboard migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.game_dashboard_private_rows(
  p_actor uuid,
  p_coach_context uuid,
  p_competitor_ids uuid[],
  p_synced_ids text[]
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $dashboard$
DECLARE
  caller_role text := pg_catalog.current_setting('role', true);
  actor_role text;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR caller_role IS NULL OR caller_role NOT IN ('coach_app', 'coach_admin')
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Dashboard scope denied';
  END IF;

  SELECT profile.role INTO actor_role FROM public.profiles profile WHERE profile.id = p_actor;
  IF caller_role = 'coach_app' THEN
    IF actor_role IS DISTINCT FROM 'coach' OR (p_coach_context IS NOT NULL AND p_coach_context <> p_actor) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Dashboard scope denied';
    END IF;
  ELSIF actor_role IS DISTINCT FROM 'admin' OR (
    p_coach_context IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.profiles selected WHERE selected.id = p_coach_context AND selected.role = 'coach'
    )
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Dashboard scope denied';
  END IF;

  RETURN (
    WITH roster AS MATERIALIZED (
      SELECT competitor.id, competitor.game_platform_id
      FROM public.competitors competitor
      WHERE competitor.id = ANY(p_competitor_ids)
        AND CASE WHEN caller_role = 'coach_app' THEN competitor.coach_id = p_actor
          ELSE p_coach_context IS NULL OR competitor.coach_id = p_coach_context END
    ),
    events AS (
      SELECT event.id, event.synced_user_id, event.event_id, event.flash_ctf_name,
        event.challenges_solved, event.points_earned, event.max_points_possible, event.rank,
        event.started_at,
        CASE pg_catalog.jsonb_typeof(event.raw_payload)
          WHEN 'object' THEN event.raw_payload
          WHEN 'string' THEN CASE
            WHEN pg_catalog.pg_input_is_valid(event.raw_payload #>> '{}', 'jsonb')
              THEN (event.raw_payload #>> '{}')::jsonb
          END
        END AS payload
      FROM public.game_platform_flash_ctf_events event
      JOIN roster ON event.synced_user_id = roster.id::text
        AND roster.game_platform_id = roster.id::text
      WHERE event.synced_user_id = ANY(p_synced_ids)
        AND EXISTS (
          SELECT FROM public.game_platform_profiles binding
          WHERE binding.competitor_id = roster.id AND binding.synced_user_id = roster.id::text
            AND binding.metactf_role = 'user' AND binding.metactf_user_id > 0
        )
      ORDER BY event.started_at DESC, event.id
      LIMIT 1000
    ),
    last_sync AS (
      SELECT COALESCE(
        (SELECT pg_catalog.max(run.completed_at) FROM public.game_platform_sync_runs run
          WHERE run.status = 'completed'),
        (SELECT COALESCE(run.completed_at, run.started_at) FROM public.game_platform_sync_runs run
          ORDER BY run.started_at DESC, run.id LIMIT 1)
      ) AS synced_at
    )
    SELECT pg_catalog.jsonb_build_object(
      'lastSyncAt', (SELECT pg_catalog.to_char(synced_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM last_sync),
      'stats', CASE WHEN caller_role = 'coach_admin' THEN COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'competitor_id', stat.competitor_id,
          'challenges_completed', stat.challenges_completed,
          'monthly_ctf_challenges', stat.monthly_ctf_challenges,
          'last_activity', stat.last_activity
        ) ORDER BY stat.competitor_id)
        FROM (
          SELECT row.competitor_id, row.challenges_completed, row.monthly_ctf_challenges, row.last_activity
          FROM public.game_platform_stats row JOIN roster ON roster.id = row.competitor_id
          ORDER BY row.competitor_id
          LIMIT 1000
        ) stat
      ), '[]'::jsonb) ELSE '[]'::jsonb END,
      'flashEvents', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'synced_user_id', event.synced_user_id,
          'event_id', event.event_id,
          'flash_ctf_name', event.flash_ctf_name,
          'challenges_solved', event.challenges_solved,
          'points_earned', event.points_earned,
          'max_points_possible', COALESCE(pg_catalog.to_jsonb(event.max_points_possible),
            CASE WHEN pg_catalog.jsonb_typeof(event.payload -> 'max_points_possible') = 'number'
              THEN event.payload -> 'max_points_possible' END),
          'rank', COALESCE(pg_catalog.to_jsonb(event.rank),
            CASE WHEN pg_catalog.jsonb_typeof(event.payload -> 'rank') = 'number' THEN event.payload -> 'rank' END),
          'started_at', event.started_at,
          'challenge_details', COALESCE((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'challenge_title', CASE WHEN pg_catalog.jsonb_typeof(challenge.value -> 'challenge_title') = 'string'
                THEN challenge.value -> 'challenge_title' END,
              'challenge_category', CASE WHEN pg_catalog.jsonb_typeof(challenge.value -> 'challenge_category') = 'string'
                THEN challenge.value -> 'challenge_category' END,
              'challenge_points', CASE WHEN pg_catalog.jsonb_typeof(challenge.value -> 'challenge_points') = 'number'
                THEN challenge.value -> 'challenge_points' END,
              'timestamp_unix', CASE WHEN pg_catalog.jsonb_typeof(challenge.value -> 'timestamp_unix') = 'number' THEN
                CASE WHEN (challenge.value ->> 'timestamp_unix')::numeric BETWEEN -8640000000000 AND 8640000000000
                  THEN challenge.value -> 'timestamp_unix' END
              END
            ) ORDER BY challenge.ordinality)
            FROM pg_catalog.jsonb_array_elements(CASE
              WHEN pg_catalog.jsonb_typeof(event.payload -> 'challenge_solves') = 'array'
                THEN event.payload -> 'challenge_solves'
              ELSE '[]'::jsonb END) WITH ORDINALITY AS challenge(value, ordinality)
            WHERE pg_catalog.jsonb_typeof(challenge.value) = 'object'
          ), '[]'::jsonb)
        ) ORDER BY event.started_at DESC, event.id) FROM events event
      ), '[]'::jsonb)
    )
  );
END;
$dashboard$;

REVOKE ALL ON FUNCTION public.game_dashboard_private_rows(uuid, uuid, uuid[], text[]) FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.game_dashboard_private_rows(uuid, uuid, uuid[], text[]) TO coach_admin, coach_app;
COMMENT ON FUNCTION public.game_dashboard_private_rows(uuid, uuid, uuid[], text[]) IS 'coach-dashboard B3b scoped dashboard projection';

DO $acl$
DECLARE
  routine oid := 'public.game_dashboard_private_rows(uuid, uuid, uuid[], text[])'::regprocedure;
  owner_role oid := 'postgres'::regrole;
  allowed oid[] := ARRAY['coach_admin'::regrole::oid, 'coach_app'::regrole::oid];
  admitted oid;
BEGIN
  FOREACH admitted IN ARRAY allowed LOOP
    IF NOT has_function_privilege(admitted, routine, 'EXECUTE')
      OR has_function_privilege(admitted, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped dashboard routine effective ACL does not match';
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR (
      acl.grantee <> owner_role AND (acl.is_grantable OR acl.grantee <> ALL(allowed))
    ))
  ) THEN
    RAISE EXCEPTION 'Scoped dashboard routine direct ACL does not match';
  END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
