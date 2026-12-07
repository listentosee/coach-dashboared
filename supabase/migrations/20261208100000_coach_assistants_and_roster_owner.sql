BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.coach_assistants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  head_coach_id uuid NOT NULL REFERENCES public.profiles(id),
  assistant_id uuid REFERENCES public.profiles(id),
  invited_email text NOT NULL CHECK (invited_email = lower(btrim(invited_email))),
  status text NOT NULL CHECK (status IN ('invited', 'active', 'ended')),
  designated_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  ended_at timestamptz,
  ended_by uuid,
  end_reason text CHECK (end_reason IN ('head_coach', 'admin', 'transfer', 'promoted', 'head_disabled')),
  CHECK (head_coach_id IS DISTINCT FROM assistant_id),
  CHECK (status <> 'active' OR (assistant_id IS NOT NULL AND activated_at IS NOT NULL)),
  CHECK (status <> 'ended' OR (ended_at IS NOT NULL AND ended_by IS NOT NULL AND end_reason IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS coach_assistants_open_head_idx
  ON public.coach_assistants (head_coach_id) WHERE status IN ('invited', 'active');
CREATE UNIQUE INDEX IF NOT EXISTS coach_assistants_open_assistant_idx
  ON public.coach_assistants (assistant_id) WHERE status IN ('invited', 'active');
CREATE UNIQUE INDEX IF NOT EXISTS coach_assistants_open_email_idx
  ON public.coach_assistants (invited_email) WHERE status IN ('invited', 'active');

ALTER TABLE public.coach_assistants ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.coach_assistants FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.coach_assistants TO authenticated;
DROP POLICY IF EXISTS coach_assistants_read_own ON public.coach_assistants;
CREATE POLICY coach_assistants_read_own ON public.coach_assistants
  FOR SELECT TO authenticated USING (auth.uid() IN (head_coach_id, assistant_id));

CREATE OR REPLACE FUNCTION public.roster_owner_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(
    (SELECT link.head_coach_id
     FROM public.coach_assistants link
     JOIN public.profiles assistant ON assistant.id = link.assistant_id
     WHERE link.assistant_id = auth.uid() AND link.status = 'active'
       AND assistant.disabled_at IS NULL),
    auth.uid()
  );
$function$;

REVOKE ALL ON FUNCTION public.roster_owner_id() FROM PUBLIC, anon, authenticated, service_role, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.roster_owner_id() TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_assistant_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.status = 'ended' THEN
    RETURN NEW;
  END IF;

  -- Ownership writes take a share lock on the same profile.
  PERFORM p.id FROM public.profiles p
  WHERE p.id IN (NEW.head_coach_id, NEW.assistant_id)
  ORDER BY p.id
  FOR UPDATE;

  IF EXISTS (
    SELECT FROM public.coach_assistants link
    WHERE link.id <> NEW.id AND link.status IN ('invited', 'active')
      AND (link.assistant_id = NEW.head_coach_id OR link.head_coach_id = NEW.assistant_id)
  ) OR EXISTS (SELECT FROM public.competitors c WHERE c.coach_id = NEW.assistant_id)
    OR EXISTS (SELECT FROM public.teams t WHERE t.coach_id = NEW.assistant_id) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Coach assistant roles conflict';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_assistant_link() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS guard_assistant_link ON public.coach_assistants;
CREATE TRIGGER guard_assistant_link
  BEFORE INSERT OR UPDATE ON public.coach_assistants
  FOR EACH ROW EXECUTE FUNCTION public.guard_assistant_link();

CREATE OR REPLACE FUNCTION public.guard_owner_coach_enabled()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  coach_disabled_at timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.coach_id IS NOT DISTINCT FROM OLD.coach_id THEN
    RETURN NEW;
  END IF;

  -- Serialize ownership writes with updates to the coach's disabled_at.
  SELECT p.disabled_at INTO coach_disabled_at
  FROM public.profiles p
  WHERE p.id = NEW.coach_id
  FOR SHARE;

  IF coach_disabled_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Coach unavailable';
  END IF;
  IF EXISTS (
    SELECT FROM public.coach_assistants link
    WHERE link.assistant_id = NEW.coach_id AND link.status IN ('invited', 'active')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Coach unavailable';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER POLICY "Coaches can manage own competitors" ON public.competitors
  USING ((public.roster_owner_id() = coach_id));

ALTER POLICY "coaches_can_update_own_competitors" ON public.competitors
  USING ((coach_id = public.roster_owner_id()));

ALTER POLICY "coaches_can_view_own_competitors" ON public.competitors
  USING ((coach_id = public.roster_owner_id()));

ALTER POLICY "Coaches can manage own teams" ON public.teams
  USING ((public.roster_owner_id() = coach_id));

ALTER POLICY "coaches_can_update_own_teams" ON public.teams
  USING ((coach_id = public.roster_owner_id()));

ALTER POLICY "coaches_can_view_own_teams" ON public.teams
  USING ((coach_id = public.roster_owner_id()));

ALTER POLICY "Coaches can manage own team members" ON public.team_members
  USING ((EXISTS ( SELECT 1
   FROM public.teams
  WHERE ((teams.id = team_members.team_id) AND (teams.coach_id = public.roster_owner_id())))));

ALTER POLICY "coaches_can_update_agreements" ON public.agreements
  USING ((EXISTS ( SELECT 1
   FROM public.competitors c
  WHERE ((c.id = agreements.competitor_id) AND (c.coach_id = public.roster_owner_id())))));

ALTER POLICY "coaches_can_view_agreements" ON public.agreements
  USING ((EXISTS ( SELECT 1
   FROM public.competitors c
  WHERE ((c.id = agreements.competitor_id) AND (c.coach_id = public.roster_owner_id())))));

ALTER POLICY "Users can view own competitor stats" ON public.game_platform_stats
  USING ((EXISTS ( SELECT 1
   FROM public.competitors
  WHERE ((competitors.id = game_platform_stats.competitor_id) AND (competitors.coach_id = public.roster_owner_id())))));

ALTER POLICY "gp_teams_coach_insert" ON public.game_platform_teams
  WITH CHECK ((public.is_admin_user() OR (team_id IN ( SELECT teams.id
   FROM public.teams
  WHERE (teams.coach_id = public.roster_owner_id())))));

ALTER POLICY "gp_teams_coach_read" ON public.game_platform_teams
  USING ((public.is_admin_user() OR (team_id IN ( SELECT teams.id
   FROM public.teams
  WHERE (teams.coach_id = public.roster_owner_id())))));

ALTER POLICY "gp_teams_coach_update" ON public.game_platform_teams
  USING ((public.is_admin_user() OR (team_id IN ( SELECT teams.id
   FROM public.teams
  WHERE (teams.coach_id = public.roster_owner_id()))))) WITH CHECK ((public.is_admin_user() OR (team_id IN ( SELECT teams.id
   FROM public.teams
  WHERE (teams.coach_id = public.roster_owner_id())))));

ALTER POLICY "gp_profiles_coach_read" ON public.game_platform_profiles
  USING ((((coach_id IS NOT NULL) AND (coach_id = auth.uid())) OR ((competitor_id IS NOT NULL) AND (competitor_id IN ( SELECT competitors.id
   FROM public.competitors
  WHERE (competitors.coach_id = public.roster_owner_id()))))));

ALTER POLICY "gp_sync_events_profile_link" ON public.game_platform_sync_events
  USING ((profile_id IN ( SELECT game_platform_profiles.id
   FROM public.game_platform_profiles
  WHERE ((game_platform_profiles.coach_id = auth.uid()) OR (game_platform_profiles.competitor_id IN ( SELECT competitors.id
           FROM public.competitors
          WHERE (competitors.coach_id = public.roster_owner_id())))))));

ALTER POLICY "coaches_select_own_competitor_certificates" ON public.competitor_certificates
  USING (
    EXISTS (
      SELECT 1 FROM public.competitors c
      WHERE c.id = competitor_certificates.competitor_id
        AND c.coach_id = public.roster_owner_id()
    )
  );

ALTER POLICY "coaches_select_own_competitor_survey_results" ON public.survey_results
  USING (
    type = 'competitor'
    AND competitor_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.competitors c
      WHERE c.id = survey_results.competitor_id
        AND c.coach_id = public.roster_owner_id()
    )
  );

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
  WHERE competitor.coach_id = (SELECT public.roster_owner_id())
    AND binding.synced_user_id = competitor.id::text
    AND competitor.game_platform_id = competitor.id::text
    AND binding.metactf_role = 'user'
    AND binding.metactf_user_id > 0;
$function$;

CREATE OR REPLACE FUNCTION public.recompute_owned_competitor_status(p_competitor_id uuid)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  UPDATE public.competitors AS c
  SET status = public.derive_competitor_status(c)
  WHERE c.id = p_competitor_id AND c.coach_id = public.roster_owner_id()
  RETURNING c.status;
$function$;

CREATE OR REPLACE FUNCTION public.regenerate_competitor_profile_link(
  p_competitor_id uuid,
  p_acting_coach_id uuid DEFAULT NULL
)
RETURNS TABLE (profile_update_token text, profile_update_token_expires timestamptz)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  UPDATE public.competitors AS c
  SET profile_update_token = public.generate_profile_update_token(),
      profile_update_token_expires = now() + interval '7 days'
  WHERE c.id = p_competitor_id
    AND auth.uid() IS NOT NULL
    AND (
      (p_acting_coach_id IS NULL AND c.coach_id = public.roster_owner_id())
      OR (c.coach_id = p_acting_coach_id AND public.is_admin_user())
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = c.coach_id AND p.is_approved
    )
  RETURNING c.profile_update_token, c.profile_update_token_expires;
$function$;

CREATE OR REPLACE FUNCTION team_image_security.can_access_object(object_name text, object_owner text, operation text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uuid_pattern constant text := '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}';
  parts text[] := pg_catalog.string_to_array(object_name, '/');
  actor uuid := auth.uid();
  admin boolean;
  target_team uuid;
  path_coach uuid;
  current_coach uuid;
  saved_image text;
  object_is_upload boolean;
  owner_is_admin boolean := false;
BEGIN
  IF actor IS NULL THEN RETURN false; END IF;
  admin := public.is_admin_user();

  IF pg_catalog.cardinality(parts) = 2 AND parts[1] = '_candidates'
     AND parts[2] ~ ('^' || uuid_pattern || '\.(png|jpg)$') THEN
    RETURN admin AND EXISTS (
      SELECT FROM public.team_image_candidates c
      WHERE c.id = pg_catalog.split_part(parts[2], '.', 1)::uuid
    ) AND (operation <> 'insert' OR object_owner = actor::text);
  END IF;

  IF pg_catalog.cardinality(parts) = 4 AND parts[1] = '_team_uploads'
     AND parts[2] ~ ('^' || uuid_pattern || '$')
     AND parts[3] ~ ('^' || uuid_pattern || '$')
     AND parts[4] ~ ('^' || uuid_pattern || '\.(png|jpg|gif|webp|avif|bmp)$') THEN
    path_coach := parts[2]::uuid;
    target_team := parts[3]::uuid;
    object_is_upload := true;
  ELSIF pg_catalog.cardinality(parts) = 3 AND parts[1] = '_team_published'
     AND parts[2] ~ ('^' || uuid_pattern || '$')
     AND parts[3] ~ ('^' || uuid_pattern || '\.(png|jpg)$') THEN
    path_coach := parts[2]::uuid;
    target_team := pg_catalog.split_part(parts[3], '.', 1)::uuid;
    object_is_upload := false;
  ELSE
    RETURN false;
  END IF;

  SELECT t.coach_id, t.image_url INTO current_coach, saved_image
  FROM public.teams t WHERE t.id = target_team;
  IF NOT FOUND OR (NOT admin AND public.roster_owner_id() IS DISTINCT FROM current_coach) THEN
    RETURN false;
  END IF;

  IF operation = 'insert' THEN
    RETURN path_coach = current_coach AND object_owner = actor::text AND (admin OR object_is_upload);
  END IF;

  IF object_owner ~ ('^' || uuid_pattern || '$') THEN
    SELECT EXISTS (
      SELECT FROM public.profiles p WHERE p.id = object_owner::uuid AND p.role = 'admin'
    ) INTO owner_is_admin;
  END IF;

  IF operation = 'select' THEN
    -- Storage removal of an unreferenced upload also needs SELECT on that object.
    RETURN object_is_upload OR coalesce(object_owner = path_coach::text, false) OR owner_is_admin
      OR coalesce(object_owner = actor::text, false) OR coalesce(saved_image = object_name, false);
  END IF;
  IF operation = 'update' THEN
    RETURN admin AND NOT object_is_upload AND owner_is_admin;
  END IF;
  IF operation = 'delete' THEN
    RETURN (coalesce(object_owner = path_coach::text, false) OR owner_is_admin
      OR coalesce(object_owner = actor::text, false) OR object_is_upload)
      AND NOT EXISTS (SELECT FROM public.teams t WHERE t.image_url = object_name);
  END IF;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION team_image_security.guard_team_image_pointer()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uuid_pattern constant text := '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}';
  actor uuid := auth.uid();
  upload_prefix text := pg_catalog.format('_team_uploads/%s/%s/', NEW.coach_id, NEW.id);
  published_prefix text := pg_catalog.format('_team_published/%s/%s', NEW.coach_id, NEW.id);
  admin boolean;
BEGIN
  IF NEW.image_url IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.image_url IS NOT DISTINCT FROM OLD.image_url
    AND NEW.id IS NOT DISTINCT FROM OLD.id THEN
    RETURN NEW;
  END IF;

  admin := public.is_admin_user();
  IF actor IS NOT NULL AND (public.roster_owner_id() = NEW.coach_id OR admin) THEN
    IF pg_catalog.starts_with(NEW.image_url, upload_prefix)
      AND pg_catalog.substr(NEW.image_url, pg_catalog.length(upload_prefix) + 1)
        ~ ('^' || uuid_pattern || '\.(png|jpg|gif|webp|avif|bmp)$') AND EXISTS (
        SELECT FROM storage.objects o
        WHERE o.bucket_id = 'team-images' AND o.name = NEW.image_url AND o.owner_id = actor::text
      ) THEN
      RETURN NEW;
    END IF;
    IF admin AND NEW.image_url IN (published_prefix || '.png', published_prefix || '.jpg')
      AND EXISTS (
        SELECT FROM storage.objects o JOIN public.profiles p ON p.id::text = o.owner_id AND p.role = 'admin'
        WHERE o.bucket_id = 'team-images' AND o.name = NEW.image_url
      ) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Team image must reference an authorized object for the same team' USING ERRCODE = '42501';
END;
$$;

GRANT SELECT (id, head_coach_id, assistant_id, invited_email, status, designated_at, activated_at, ended_at, ended_by, end_reason)
  ON public.coach_assistants TO coach_app, coach_admin;
GRANT INSERT (head_coach_id, assistant_id, invited_email, status, activated_at)
  ON public.coach_assistants TO coach_app;
GRANT UPDATE (assistant_id, status, activated_at, ended_at, ended_by, end_reason)
  ON public.coach_assistants TO coach_app, coach_admin;

DROP POLICY IF EXISTS central_app_select_coach_assistants ON public.coach_assistants;
CREATE POLICY central_app_select_coach_assistants ON public.coach_assistants
  FOR SELECT TO coach_app USING (true);

DROP POLICY IF EXISTS central_app_insert_coach_assistants ON public.coach_assistants;
CREATE POLICY central_app_insert_coach_assistants ON public.coach_assistants
  FOR INSERT TO coach_app WITH CHECK (true);

DROP POLICY IF EXISTS central_app_update_coach_assistants ON public.coach_assistants;
CREATE POLICY central_app_update_coach_assistants ON public.coach_assistants
  FOR UPDATE TO coach_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS central_admin_select_coach_assistants ON public.coach_assistants;
CREATE POLICY central_admin_select_coach_assistants ON public.coach_assistants
  FOR SELECT TO coach_admin USING (true);

DROP POLICY IF EXISTS central_admin_update_coach_assistants ON public.coach_assistants;
CREATE POLICY central_admin_update_coach_assistants ON public.coach_assistants
  FOR UPDATE TO coach_admin USING (true) WITH CHECK (true);

COMMIT;
