BEGIN;

-- Keep the existing worker and trusted-route grants on a clean replay.
-- The historical catalog snapshot revoked these privileges in the replay.
GRANT UPDATE (
  grade, gender, race, ethnicity, years_competing, level_of_technology,
  email_personal, parent_name, parent_email, parent_email_is_valid,
  parent_email_validated_at, parent_email_invalid_reason,
  profile_update_token, profile_update_token_expires, updated_at, status,
  participation_agreement_date, media_release_date, game_platform_id,
  game_platform_synced_at, game_platform_sync_error, game_platform_onboarding_email
) ON TABLE public.competitors TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.game_platform_profiles TO service_role;
GRANT SELECT, INSERT ON TABLE public.job_queue TO service_role;
GRANT INSERT ON TABLE public.activity_logs TO service_role;

CREATE OR REPLACE FUNCTION public.derive_competitor_status(p_competitor public.competitors)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN nullif(p_competitor.grade, '') IS NULL
      OR nullif(p_competitor.gender, '') IS NULL
      OR nullif(p_competitor.race, '') IS NULL
      OR nullif(p_competitor.ethnicity, '') IS NULL
      OR nullif(p_competitor.level_of_technology, '') IS NULL
      OR p_competitor.years_competing IS NULL THEN 'pending'
    WHEN p_competitor.is_18_or_over IS TRUE
      AND nullif(p_competitor.email_school, '') IS NULL THEN 'pending'
    WHEN p_competitor.is_18_or_over IS NOT TRUE
      AND (nullif(p_competitor.parent_name, '') IS NULL OR nullif(p_competitor.parent_email, '') IS NULL) THEN 'pending'
    WHEN nullif(p_competitor.game_platform_id, '') IS NULL THEN 'profile'
    WHEN CASE WHEN p_competitor.is_18_or_over IS TRUE
      THEN p_competitor.participation_agreement_date IS NOT NULL
      ELSE p_competitor.media_release_date IS NOT NULL
    END THEN 'complete'
    ELSE 'in_the_game_not_compliant'
  END;
$function$;

REVOKE ALL ON FUNCTION public.derive_competitor_status(public.competitors) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.derive_competitor_status(public.competitors) TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_competitor_server_owned_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  -- A verified human session is still the DB actor in a Next.js server route.
  IF current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.participation_agreement_date IS NOT NULL
      OR NEW.media_release_date IS NOT NULL
      OR NEW.status IS DISTINCT FROM 'pending'
      OR NEW.game_platform_id IS NOT NULL
      OR NEW.parent_email_is_valid IS NOT NULL
      OR NEW.parent_email_validated_at IS NOT NULL
      OR NEW.parent_email_invalid_reason IS NOT NULL
      OR NEW.profile_update_token IS NOT NULL
      OR NEW.profile_update_token_expires IS NOT NULL
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;
    -- The existing set_profile_update_token trigger runs after this guard.
  ELSE
    IF ROW(
        NEW.participation_agreement_date, NEW.media_release_date, NEW.status, NEW.game_platform_id,
        NEW.parent_email_is_valid, NEW.parent_email_validated_at, NEW.parent_email_invalid_reason,
        NEW.profile_update_token, NEW.profile_update_token_expires, NEW.coach_id
      ) IS DISTINCT FROM ROW(
        OLD.participation_agreement_date, OLD.media_release_date, OLD.status, OLD.game_platform_id,
        OLD.parent_email_is_valid, OLD.parent_email_validated_at, OLD.parent_email_invalid_reason,
        OLD.profile_update_token, OLD.profile_update_token_expires, OLD.coach_id
      )
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;

    IF nullif(lower(btrim(NEW.parent_email)), '') IS DISTINCT FROM nullif(lower(btrim(OLD.parent_email)), '') THEN
      NEW.parent_email_is_valid := NULL;
      NEW.parent_email_validated_at := NULL;
      NEW.parent_email_invalid_reason := NULL;
    END IF;

    -- Changes outside the derivation (for example active/inactive) keep their existing behavior.
    IF ROW(NEW.grade, NEW.gender, NEW.race, NEW.ethnicity, NEW.level_of_technology,
           NEW.years_competing, NEW.is_18_or_over, NEW.email_school, NEW.parent_name, NEW.parent_email)
      IS NOT DISTINCT FROM
       ROW(OLD.grade, OLD.gender, OLD.race, OLD.ethnicity, OLD.level_of_technology,
           OLD.years_competing, OLD.is_18_or_over, OLD.email_school, OLD.parent_name, OLD.parent_email)
    THEN
      RETURN NEW;
    END IF;
  END IF;

  NEW.status := public.derive_competitor_status(NEW);
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_competitor_server_owned_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_competitor_server_owned_writes ON public.competitors;
CREATE TRIGGER guard_competitor_server_owned_writes
BEFORE INSERT OR UPDATE ON public.competitors
FOR EACH ROW EXECUTE FUNCTION public.guard_competitor_server_owned_writes();

ALTER FUNCTION public.generate_profile_update_token() SET search_path = pg_catalog, extensions;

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
      (p_acting_coach_id IS NULL AND c.coach_id = auth.uid())
      OR (c.coach_id = p_acting_coach_id AND public.is_admin_user())
    )
  RETURNING c.profile_update_token, c.profile_update_token_expires;
$function$;

REVOKE ALL ON FUNCTION public.regenerate_competitor_profile_link(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.regenerate_competitor_profile_link(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.recompute_owned_competitor_status(p_competitor_id uuid)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  UPDATE public.competitors AS c
  SET status = public.derive_competitor_status(c)
  WHERE c.id = p_competitor_id AND c.coach_id = auth.uid()
  RETURNING c.status;
$function$;

REVOKE ALL ON FUNCTION public.recompute_owned_competitor_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recompute_owned_competitor_status(uuid) TO authenticated;

COMMIT;
