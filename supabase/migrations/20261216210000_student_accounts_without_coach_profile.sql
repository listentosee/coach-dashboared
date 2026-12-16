-- Every student account was given an approved coach profile: the signup trigger
-- checked a tag that Supabase Auth adds only after the insert it fires on.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  is_self_registration boolean := COALESCE(
    NEW.email IS NOT NULL
      AND NEW.email_confirmed_at IS NULL
      AND NEW.invited_at IS NULL
      AND NEW.raw_app_meta_data->>'provider' = 'email'
      AND NEW.raw_user_meta_data->>'organization_type' IS NOT NULL
      AND pg_catalog.jsonb_typeof(NEW.raw_user_meta_data->'registration_meta') = 'object',
    false
  );
BEGIN
  -- Supabase Auth's admin createUser writes app_metadata after this insert, so the
  -- student tag is not visible here. A game handle address belongs to a student account.
  IF NEW.raw_app_meta_data->>'account_type' = 'student'
    OR NEW.email ~ '^cg-[abcdefghjkmnpqrstuvwxyz23456789]{6}@cyber-guild[.]org$' THEN
    RETURN NEW;
  END IF;

  IF NEW.email IS NOT NULL THEN
    INSERT INTO public.profiles (
      id,
      email,
      role,
      full_name,
      first_name,
      last_name,
      school_name,
      mobile_number,
      division,
      region,
      monday_coach_id,
      is_approved,
      live_scan_completed,
      mandated_reporter_completed,
      organization_type,
      registration_meta,
      must_change_password,
      coach_registration_pending
    )
    VALUES (
      NEW.id,
      NEW.email,
      'coach',
      COALESCE(NEW.raw_user_meta_data->>'name', NEW.raw_user_meta_data->>'fullName', ''),
      COALESCE(NEW.raw_user_meta_data->>'first_name', ''),
      COALESCE(NEW.raw_user_meta_data->>'last_name', ''),
      COALESCE(NEW.raw_user_meta_data->>'school_name', ''),
      COALESCE(NEW.raw_user_meta_data->>'mobile_number', ''),
      COALESCE(NEW.raw_user_meta_data->>'division', ''),
      COALESCE(NEW.raw_user_meta_data->>'region', ''),
      NULL,
      NOT is_self_registration,
      COALESCE((NEW.raw_user_meta_data->>'live_scan_completed')::boolean, false),
      COALESCE((NEW.raw_user_meta_data->>'mandated_reporter_completed')::boolean, false),
      NEW.raw_user_meta_data->>'organization_type',
      NEW.raw_user_meta_data->'registration_meta',
      is_self_registration,
      is_self_registration
    )
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      role = EXCLUDED.role,
      full_name = EXCLUDED.full_name,
      first_name = EXCLUDED.first_name,
      last_name = EXCLUDED.last_name,
      school_name = EXCLUDED.school_name,
      mobile_number = EXCLUDED.mobile_number,
      division = EXCLUDED.division,
      region = EXCLUDED.region,
      is_approved = EXCLUDED.is_approved,
      live_scan_completed = EXCLUDED.live_scan_completed,
      mandated_reporter_completed = EXCLUDED.mandated_reporter_completed,
      organization_type = EXCLUDED.organization_type,
      registration_meta = EXCLUDED.registration_meta,
      updated_at = now();

    -- The trigger creates a coach profile, so use the existing email-based link.
    BEGIN
      UPDATE public.coaches
      SET auth_user_id = NEW.id, updated_at = now()
      WHERE email = NEW.email AND auth_user_id IS NULL;
    EXCEPTION
      WHEN OTHERS THEN
        RAISE WARNING 'Could not link coach record (SQLSTATE %)', SQLSTATE;
    END;
  END IF;

  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RAISE WARNING 'Error in handle_new_user trigger (SQLSTATE %)', SQLSTATE;
    RETURN NEW;
END;
$function$;

-- Roster rows cascade from a profile, so refuse to clean up one that owns any.
DO $cleanup$
BEGIN
  IF EXISTS (
    SELECT FROM auth.users u
    WHERE u.raw_app_meta_data->>'account_type' = 'student'
      AND (EXISTS (SELECT FROM public.competitors c WHERE c.coach_id = u.id)
        OR EXISTS (SELECT FROM public.teams t WHERE t.coach_id = u.id)
        OR EXISTS (SELECT FROM public.game_platform_profiles g WHERE g.coach_id = u.id))
  ) THEN
    RAISE EXCEPTION 'A student account owns roster data; review it before removing its profile';
  END IF;

  DELETE FROM public.profiles p
  USING auth.users u
  WHERE u.id = p.id
    AND u.raw_app_meta_data->>'account_type' = 'student'
    AND p.role = 'coach';
END;
$cleanup$;

COMMIT;
