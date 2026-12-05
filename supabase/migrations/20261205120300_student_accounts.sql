BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.competitors
  ADD COLUMN auth_user_id uuid UNIQUE;

CREATE TABLE public.student_activations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competitor_id uuid NOT NULL REFERENCES public.competitors(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX student_activations_competitor_id_idx ON public.student_activations (competitor_id);

ALTER TABLE public.student_activations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.student_activations FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT, SELECT ON TABLE public.student_activations TO coach_app;
GRANT UPDATE (used_at) ON TABLE public.student_activations TO coach_app;

CREATE POLICY central_app_select_student_activations
  ON public.student_activations FOR SELECT TO coach_app USING (true);
CREATE POLICY central_app_insert_student_activations
  ON public.student_activations FOR INSERT TO coach_app WITH CHECK (true);
CREATE POLICY central_app_update_student_activations
  ON public.student_activations FOR UPDATE TO coach_app USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.guard_competitor_server_owned_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  -- A verified human session is still the DB actor in a Next.js server route.
  IF current_user IN ('postgres', 'supabase_admin', 'coach_app', 'coach_admin') THEN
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
      OR NEW.game_handle IS NOT NULL
      OR NEW.auth_user_id IS NOT NULL
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;
    -- The existing set_profile_update_token trigger runs after this guard.
  ELSE
    IF ROW(
        NEW.participation_agreement_date, NEW.media_release_date, NEW.status, NEW.game_platform_id,
        NEW.parent_email_is_valid, NEW.parent_email_validated_at, NEW.parent_email_invalid_reason,
        NEW.profile_update_token, NEW.profile_update_token_expires, NEW.coach_id, NEW.game_handle, NEW.auth_user_id
      ) IS DISTINCT FROM ROW(
        OLD.participation_agreement_date, OLD.media_release_date, OLD.status, OLD.game_platform_id,
        OLD.parent_email_is_valid, OLD.parent_email_validated_at, OLD.parent_email_invalid_reason,
        OLD.profile_update_token, OLD.profile_update_token_expires, OLD.coach_id, OLD.game_handle, OLD.auth_user_id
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
  IF NEW.raw_app_meta_data->>'account_type' = 'student' THEN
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
      true,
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

COMMIT;
