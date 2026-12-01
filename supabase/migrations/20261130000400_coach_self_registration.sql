BEGIN;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS organization_type text,
  ADD COLUMN IF NOT EXISTS registration_meta jsonb;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
BEGIN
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
      registration_meta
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
      NULLIF(NEW.raw_user_meta_data->>'monday_coach_id', ''),
      true,
      COALESCE((NEW.raw_user_meta_data->>'live_scan_completed')::boolean, false),
      COALESCE((NEW.raw_user_meta_data->>'mandated_reporter_completed')::boolean, false),
      NEW.raw_user_meta_data->>'organization_type',
      NEW.raw_user_meta_data->'registration_meta'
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
      monday_coach_id = EXCLUDED.monday_coach_id,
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

COMMIT;
