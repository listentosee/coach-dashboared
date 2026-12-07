BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS disabled_at timestamptz;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.profiles'::regclass AND conname = 'profiles_disabled_not_approved'
  ) THEN
    ALTER TABLE public.profiles ADD CONSTRAINT profiles_disabled_not_approved
      CHECK (NOT (is_approved AND disabled_at IS NOT NULL));
  END IF;
END;
$migration$;

CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon')
    AND COALESCE(
      NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
      NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
      ''
    ) NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF (CASE TG_OP
    WHEN 'INSERT' THEN NEW.role IS DISTINCT FROM 'coach'::public.user_role
      OR NEW.is_approved IS TRUE
      OR NEW.disabled_at IS NOT NULL
      OR NEW.monday_coach_id IS NOT NULL
      OR NEW.must_change_password IS TRUE
      OR NEW.coach_registration_pending IS TRUE
    ELSE NEW.role IS DISTINCT FROM OLD.role
      OR NEW.is_approved IS DISTINCT FROM OLD.is_approved
      OR NEW.disabled_at IS DISTINCT FROM OLD.disabled_at
      OR NEW.monday_coach_id IS DISTINCT FROM OLD.monday_coach_id
      OR NEW.must_change_password IS DISTINCT FROM OLD.must_change_password
      OR NEW.coach_registration_pending IS DISTINCT FROM OLD.coach_registration_pending
  END) THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'Profile authorization fields are server-managed';
  END IF;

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

DROP TRIGGER IF EXISTS set_profile_update_token ON public.competitors;
DROP FUNCTION IF EXISTS public.set_profile_update_token_with_expiry();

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
    AND EXISTS (
      SELECT 1 FROM public.profiles p WHERE p.id = c.coach_id AND p.is_approved
    )
  RETURNING c.profile_update_token, c.profile_update_token_expires;
$function$;

DROP POLICY IF EXISTS central_app_insert_student_activations ON public.student_activations;
CREATE POLICY central_app_insert_student_activations ON public.student_activations
  FOR INSERT TO coach_app
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.competitors c
    JOIN public.profiles p ON p.id = c.coach_id
    WHERE c.id = competitor_id AND p.is_approved
  ));

GRANT INSERT ON public.student_activations TO coach_admin;
DROP POLICY IF EXISTS central_admin_insert_student_activations ON public.student_activations;
CREATE POLICY central_admin_insert_student_activations ON public.student_activations
  FOR INSERT TO coach_admin
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.competitors c
    JOIN public.profiles p ON p.id = c.coach_id
    WHERE c.id = competitor_id AND p.is_approved
  ));

GRANT SELECT (id, is_approved) ON public.profiles TO coach_student;
DROP POLICY IF EXISTS central_student_select_profiles ON public.profiles;
CREATE POLICY central_student_select_profiles ON public.profiles
  FOR SELECT TO coach_student USING (true);

-- Use the same reviewed coach cohort for all three backfill writes.
CREATE TEMP TABLE coach_approval_backfill ON COMMIT DROP AS
SELECT p.id
FROM public.profiles p
WHERE p.role = 'coach' AND p.registration_meta->>'version' = '2'
  AND NOT EXISTS (
    SELECT 1 FROM public.activity_logs a
    WHERE a.user_id = p.id
      AND a.action = 'coach_registration_email_sent'
      AND a.metadata->>'kind' = 'welcome'
  );

UPDATE public.competitors c
SET profile_update_token = NULL, profile_update_token_expires = NULL
FROM pg_temp.coach_approval_backfill b
WHERE c.coach_id = b.id
  AND (c.profile_update_token IS NOT NULL OR c.profile_update_token_expires IS NOT NULL);

DELETE FROM public.student_activations a
USING public.competitors c, pg_temp.coach_approval_backfill b
WHERE a.competitor_id = c.id AND c.coach_id = b.id AND a.used_at IS NULL;

UPDATE public.profiles p
SET is_approved = false
FROM pg_temp.coach_approval_backfill b
WHERE p.id = b.id AND p.is_approved;

COMMIT;
