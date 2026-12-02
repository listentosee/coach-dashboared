BEGIN;

REVOKE ALL PRIVILEGES ON TABLE public.game_platform_challenge_solves,
  public.game_platform_flash_ctf_events, public.game_platform_sync_state
FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.game_platform_profiles FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.game_platform_profiles
FROM authenticated;

-- Table revocation does not remove historically configured column grants.
DO $$
DECLARE
  table_name text;
  column_names text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'game_platform_challenge_solves', 'game_platform_flash_ctf_events', 'game_platform_sync_state'
  ] LOOP
    SELECT string_agg(pg_catalog.quote_ident(attname), ', ' ORDER BY attnum)
      INTO column_names
    FROM pg_catalog.pg_attribute
    WHERE attrelid = pg_catalog.to_regclass('public.' || table_name) AND attnum > 0 AND NOT attisdropped;
    EXECUTE pg_catalog.format(
      'REVOKE ALL PRIVILEGES (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated', column_names, table_name
    );
  END LOOP;

  SELECT string_agg(pg_catalog.quote_ident(attname), ', ' ORDER BY attnum)
    INTO column_names
  FROM pg_catalog.pg_attribute
  WHERE attrelid = 'public.game_platform_profiles'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE pg_catalog.format(
    'REVOKE ALL PRIVILEGES (%s) ON TABLE public.game_platform_profiles FROM PUBLIC, anon', column_names
  );
  EXECUTE pg_catalog.format(
    'REVOKE INSERT (%1$s), UPDATE (%1$s), REFERENCES (%1$s) ON TABLE public.game_platform_profiles FROM authenticated',
    column_names
  );
END $$;

DROP POLICY IF EXISTS gp_profiles_coach_insert ON public.game_platform_profiles;
DROP POLICY IF EXISTS gp_profiles_coach_update ON public.game_platform_profiles;

-- Profile reads retain the existing scoped coach/admin policies. Only the existing
-- integration identity writes mappings and sync data.
GRANT SELECT ON TABLE public.game_platform_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.game_platform_profiles TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.game_platform_challenge_solves,
  public.game_platform_flash_ctf_events, public.game_platform_sync_state TO service_role;

GRANT SELECT (synced_user_id, challenge_title, challenge_category, challenge_points, source, solved_at)
  ON TABLE public.game_platform_challenge_solves TO authenticated;
GRANT SELECT (synced_user_id, event_id, flash_ctf_name, challenges_solved, points_earned,
  max_points_possible, rank, started_at)
  ON TABLE public.game_platform_flash_ctf_events TO authenticated;
GRANT SELECT (synced_user_id, last_result, last_attempt_at, last_remote_accessed_at, last_login_at, error_message)
  ON TABLE public.game_platform_sync_state TO authenticated;

-- Complete the existing report and dashboard embeds under the P6a row policies.
GRANT SELECT (division, affiliation, game_platform_synced_at, game_platform_id)
  ON TABLE public.teams TO authenticated;
GRANT SELECT (position) ON TABLE public.team_members TO authenticated;
GRANT SELECT (title) ON TABLE public.nice_framework_work_roles TO authenticated;

REVOKE ALL PRIVILEGES ON SEQUENCE public.game_platform_challenge_solves_id_seq,
  public.game_platform_flash_ctf_events_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SEQUENCE public.game_platform_challenge_solves_id_seq,
  public.game_platform_flash_ctf_events_id_seq TO service_role;

-- Compute the verified coach IDs once per statement, independently of the
-- candidate activity rows being scanned.
CREATE OR REPLACE FUNCTION public.readable_game_activity_synced_user_ids()
RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT binding.synced_user_id
  FROM public.game_platform_profiles AS binding
  JOIN public.competitors AS competitor ON competitor.id = binding.competitor_id
  WHERE competitor.coach_id = (SELECT auth.uid())
    AND binding.synced_user_id = competitor.id::text
    AND competitor.game_platform_id = competitor.id::text
    AND binding.metactf_role = 'user'
    AND binding.metactf_user_id > 0;
$function$;
REVOKE ALL ON FUNCTION public.readable_game_activity_synced_user_ids() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.readable_game_activity_synced_user_ids() TO authenticated;

CREATE OR REPLACE FUNCTION public.can_read_competitor_game_activity(p_synced_user_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    (SELECT public.is_admin_user())
    OR p_synced_user_id = ANY(ARRAY(SELECT public.readable_game_activity_synced_user_ids()))
  );
$function$;
REVOKE ALL ON FUNCTION public.can_read_competitor_game_activity(text) FROM PUBLIC, anon, authenticated, service_role;

DROP POLICY IF EXISTS allow_all_access_for_now ON public.game_platform_challenge_solves;
DROP POLICY IF EXISTS allow_all_access_for_now ON public.game_platform_flash_ctf_events;
DROP POLICY IF EXISTS allow_all_access_for_now ON public.game_platform_sync_state;
DROP POLICY IF EXISTS gp_challenge_solves_authorized_select ON public.game_platform_challenge_solves;
DROP POLICY IF EXISTS gp_flash_events_authorized_select ON public.game_platform_flash_ctf_events;
DROP POLICY IF EXISTS gp_sync_state_authorized_select ON public.game_platform_sync_state;

CREATE POLICY gp_challenge_solves_authorized_select ON public.game_platform_challenge_solves
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin_user())
    OR synced_user_id = ANY(ARRAY(SELECT public.readable_game_activity_synced_user_ids()))
  );
CREATE POLICY gp_flash_events_authorized_select ON public.game_platform_flash_ctf_events
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin_user())
    OR synced_user_id = ANY(ARRAY(SELECT public.readable_game_activity_synced_user_ids()))
  );
CREATE POLICY gp_sync_state_authorized_select ON public.game_platform_sync_state
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin_user())
    OR synced_user_id = ANY(ARRAY(SELECT public.readable_game_activity_synced_user_ids()))
  );

-- Keep the caller-rights aggregates scoped by the table policies.
REVOKE EXECUTE ON FUNCTION public.get_dashboard_category_totals(text[]),
  public.get_work_based_learning_hours(text[], timestamptz, timestamptz, int, int, int, int, int, text),
  public.get_analytics_challenge_activity_monthly() FROM PUBLIC, anon;

-- Only return the report fields derived from provider payloads, after resolving the
-- competitor using the same verified binding and authorization as table reads.
CREATE OR REPLACE FUNCTION public.get_competitor_game_report_activity(p_competitor_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH binding AS (
    SELECT profile.synced_user_id
    FROM public.game_platform_profiles AS profile
    JOIN public.competitors AS competitor ON competitor.id = profile.competitor_id
    WHERE profile.competitor_id = p_competitor_id
      AND profile.synced_user_id = p_competitor_id::text
      AND competitor.game_platform_id = competitor.id::text
      AND profile.metactf_role = 'user'
      AND profile.metactf_user_id > 0
      AND public.can_read_competitor_game_activity(profile.synced_user_id)
  ),
  solves AS (
    SELECT solve.id, solve.challenge_title, solve.challenge_category, solve.challenge_points,
      solve.source, solve.solved_at,
      CASE WHEN pg_catalog.jsonb_typeof(solve.raw_payload->'nist_nice_work_roles') = 'array' THEN (
        SELECT COALESCE(pg_catalog.jsonb_agg(role_code), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements(solve.raw_payload->'nist_nice_work_roles') AS roles(role_code)
        WHERE pg_catalog.jsonb_typeof(role_code) = 'string'
      ) ELSE '[]'::jsonb END AS nist_roles
    FROM public.game_platform_challenge_solves AS solve
    JOIN binding ON binding.synced_user_id = solve.synced_user_id
    ORDER BY solve.id
    LIMIT 1000
  ),
  events AS (
    SELECT event.event_id, event.flash_ctf_name, event.started_at, event.challenges_solved,
      event.points_earned,
      COALESCE(pg_catalog.to_jsonb(event.rank),
        CASE WHEN pg_catalog.jsonb_typeof(event.raw_payload->'rank') = 'number'
          THEN event.raw_payload->'rank' END) AS rank,
      COALESCE(pg_catalog.to_jsonb(event.max_points_possible),
        CASE WHEN pg_catalog.jsonb_typeof(event.raw_payload->'max_points_possible') = 'number'
          THEN event.raw_payload->'max_points_possible' END) AS max_points_possible
    FROM public.game_platform_flash_ctf_events AS event
    JOIN binding ON binding.synced_user_id = event.synced_user_id
    ORDER BY event.started_at DESC NULLS LAST, event.id
    LIMIT 1000
  )
  SELECT pg_catalog.jsonb_build_object(
    'solves', COALESCE((SELECT pg_catalog.jsonb_agg(solves ORDER BY id) FROM solves), '[]'::jsonb),
    'events', COALESCE((SELECT pg_catalog.jsonb_agg(events ORDER BY started_at DESC NULLS LAST, event_id) FROM events), '[]'::jsonb)
  );
$function$;
REVOKE ALL ON FUNCTION public.get_competitor_game_report_activity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_competitor_game_report_activity(uuid) TO authenticated;

COMMIT;
