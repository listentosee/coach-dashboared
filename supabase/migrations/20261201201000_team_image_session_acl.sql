BEGIN;

-- Restore the team-image projections needed by the verified admin session.
-- Queue status SELECT comes from the prior P5 migration (20261201200000).
GRANT SELECT (id, name, image_url, coach_id) ON TABLE public.teams TO authenticated;
GRANT SELECT (team_id, competitor_id) ON TABLE public.team_members TO authenticated;
GRANT UPDATE (image_url, updated_at) ON TABLE public.teams TO authenticated;

COMMIT;
