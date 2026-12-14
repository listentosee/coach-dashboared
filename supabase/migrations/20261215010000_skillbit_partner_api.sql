BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. Solve numbers are unique within one system (Labs) or one Flash CTF event, not across them.
--    event_key is the Flash CTF event id, and empty for Labs.
ALTER TABLE public.game_platform_challenge_solves
  ADD COLUMN IF NOT EXISTS event_key text NOT NULL DEFAULT '';
ALTER TABLE public.game_platform_challenge_solves
  DROP CONSTRAINT IF EXISTS game_platform_challenge_solves_synced_user_solve_key;
ALTER TABLE public.game_platform_challenge_solves
  ADD CONSTRAINT game_platform_challenge_solves_user_source_event_solve_key
  UNIQUE (synced_user_id, source, event_key, challenge_solve_id);

-- 2. Totals per student, added up in the database so that no row cap applies.
--    One row per requested ID, with zeros when nothing is stored.
CREATE FUNCTION public.get_game_platform_totals(p_synced_user_ids text[])
RETURNS TABLE (
  synced_user_id text,
  challenges_completed integer,
  total_score integer,
  monthly_ctf_challenges integer,
  last_activity timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT requested.id, solves.completed, solves.points, events.completed,
    GREATEST(solves.latest, events.latest)
  FROM (SELECT DISTINCT listed.id FROM unnest(p_synced_user_ids) AS listed(id)) AS requested
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS completed,
      COALESCE(sum(solve.challenge_points), 0)::integer AS points,
      max(solve.solved_at) AS latest
    FROM public.game_platform_challenge_solves AS solve
    WHERE solve.synced_user_id = requested.id
  ) AS solves
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(event.challenges_solved), 0)::integer AS completed,
      max(event.started_at) AS latest
    FROM public.game_platform_flash_ctf_events AS event
    WHERE event.synced_user_id = requested.id
  ) AS events;
$function$;

REVOKE ALL ON FUNCTION public.get_game_platform_totals(text[])
  FROM PUBLIC, anon, authenticated, service_role;
-- The schedule runs jobs as coach_app; the admin worker button runs them as coach_admin,
-- which already reads both tables.
GRANT EXECUTE ON FUNCTION public.get_game_platform_totals(text[]) TO coach_app, coach_admin;

-- 3. The student page reads four totals columns. The app binds the row to the verified session.
GRANT SELECT (competitor_id, challenges_completed, total_score, last_activity)
  ON TABLE public.game_platform_stats TO coach_student;
CREATE POLICY central_student_select_game_platform_stats
  ON public.game_platform_stats FOR SELECT TO coach_student USING (true);

-- 4. Old MetaCTF numbers do not exist in SkillBit. The next sync links each student again
--    and reads all earlier solves.
UPDATE public.game_platform_sync_state AS state
SET last_odl_synced_at = NULL, updated_at = now()
FROM public.game_platform_profiles AS mapping
WHERE mapping.competitor_id IS NOT NULL
  AND state.synced_user_id = mapping.synced_user_id;
UPDATE public.game_platform_profiles
SET metactf_user_id = NULL, metactf_username = NULL, sync_error = NULL, status = 'pending', updated_at = now()
WHERE competitor_id IS NOT NULL;

-- 5. These job types no longer exist in the app. The paused sync and totals jobs stay as they are.
DELETE FROM public.job_queue
WHERE task_type IN (
  'game_platform_profile_refresh',
  'game_platform_onboard_competitors',
  'game_platform_onboard_coaches',
  'game_platform_flash_ctf_sync'
);

COMMIT;
