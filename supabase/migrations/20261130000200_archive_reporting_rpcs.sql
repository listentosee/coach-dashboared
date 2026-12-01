BEGIN;

CREATE OR REPLACE FUNCTION public.list_archived_seasons()
RETURNS TABLE (
  snapshot_id uuid,
  season_label text,
  archived_at timestamptz,
  status text,
  competitor_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, student_archive
AS $$
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'not authorized';
  END IF;

  RETURN QUERY
    SELECT s.snapshot_id, s.season_label, s.archived_at, s.status, count(c.id)::integer
    FROM student_archive.snapshots AS s
    LEFT JOIN student_archive.competitors AS c ON c.snapshot_id = s.snapshot_id
    GROUP BY s.snapshot_id
    ORDER BY s.archived_at DESC, s.snapshot_id;
END
$$;

CREATE OR REPLACE FUNCTION public.get_archived_season_summary(p_snapshot_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, student_archive
AS $$
DECLARE
  v_summary jsonb;
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'not authorized';
  END IF;

  SELECT jsonb_build_object(
    'snapshot_id', s.snapshot_id,
    'season_label', s.season_label,
    'archived_at', s.archived_at,
    'status', s.status,
    'counts', jsonb_build_object(
      'competitors', (
        SELECT count(*) FROM student_archive.competitors WHERE snapshot_id = p_snapshot_id
      ),
      'agreements', (
        SELECT count(*) FROM student_archive.agreements WHERE snapshot_id = p_snapshot_id
      ),
      'teams', (
        SELECT count(*) FROM student_archive.teams WHERE snapshot_id = p_snapshot_id
      ),
      'team_members', (
        SELECT count(*) FROM student_archive.team_members WHERE snapshot_id = p_snapshot_id
      ),
      'game_platform_profiles', (
        SELECT count(*) FROM student_archive.game_platform_profiles WHERE snapshot_id = p_snapshot_id
      ),
      'game_platform_stats', (
        SELECT count(*) FROM student_archive.game_platform_stats WHERE snapshot_id = p_snapshot_id
      ),
      'game_platform_challenge_solves', (
        SELECT count(*) FROM student_archive.game_platform_challenge_solves WHERE snapshot_id = p_snapshot_id
      ),
      'game_platform_flash_ctf_events', (
        SELECT count(*) FROM student_archive.game_platform_flash_ctf_events WHERE snapshot_id = p_snapshot_id
      ),
      'competitor_certificates', (
        SELECT count(*) FROM student_archive.competitor_certificates WHERE snapshot_id = p_snapshot_id
      ),
      'survey_results', (
        SELECT count(*) FROM student_archive.survey_results WHERE snapshot_id = p_snapshot_id
      ),
      'competitor_announcement_recipients', (
        SELECT count(*) FROM student_archive.competitor_announcement_recipients WHERE snapshot_id = p_snapshot_id
      )
    ),
    'by_division', (
      SELECT coalesce(jsonb_object_agg(division_counts.label, division_counts.total), '{}'::jsonb)
      FROM (
        SELECT coalesce(c.division::text, 'unknown') AS label, count(*) AS total
        FROM student_archive.competitors AS c
        WHERE c.snapshot_id = p_snapshot_id
        GROUP BY 1
      ) AS division_counts
    ),
    'by_program_track', (
      SELECT coalesce(jsonb_object_agg(track_counts.label, track_counts.total), '{}'::jsonb)
      FROM (
        SELECT coalesce(c.program_track, 'unknown') AS label, count(*) AS total
        FROM student_archive.competitors AS c
        WHERE c.snapshot_id = p_snapshot_id
        GROUP BY 1
      ) AS track_counts
    )
  )
  INTO v_summary
  FROM student_archive.snapshots AS s
  WHERE s.snapshot_id = p_snapshot_id;

  RETURN v_summary;
END
$$;

CREATE OR REPLACE FUNCTION public.search_archived_students(p_snapshot_id uuid, p_q text)
RETURNS TABLE (
  competitor_id uuid,
  first_name text,
  last_name text,
  coach_name text,
  team_name text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, student_archive
AS $$
DECLARE
  v_query text;
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'not authorized';
  END IF;

  v_query := nullif(lower(btrim(p_q)), '');

  RETURN QUERY
    SELECT c.id, c.first_name, c.last_name, c.coach_name, m.team_name
    FROM student_archive.competitors AS c
    LEFT JOIN student_archive.team_members AS m
      ON m.snapshot_id = c.snapshot_id AND m.competitor_id = c.id
    WHERE c.snapshot_id = p_snapshot_id
      AND (
        v_query IS NULL
        OR strpos(lower(c.first_name), v_query) > 0
        OR strpos(lower(c.last_name), v_query) > 0
        OR strpos(lower(c.coach_name), v_query) > 0
      )
    ORDER BY c.last_name, c.first_name, c.id
    LIMIT 100;
END
$$;

REVOKE ALL ON FUNCTION public.list_archived_seasons() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_archived_season_summary(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.search_archived_students(uuid, text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.list_archived_seasons() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_archived_season_summary(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.search_archived_students(uuid, text) TO authenticated;

COMMIT;
