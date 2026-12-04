BEGIN;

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
      OR NEW.monday_coach_id IS NOT NULL
      OR NEW.must_change_password IS TRUE
      OR NEW.coach_registration_pending IS TRUE
    ELSE NEW.role IS DISTINCT FROM OLD.role
      OR NEW.is_approved IS DISTINCT FROM OLD.is_approved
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

CREATE OR REPLACE FUNCTION public.guard_message_sender()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  claims jsonb := NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb;
  actor_id uuid;
BEGIN
  -- Definer RPCs still carry the calling API session's JWT role.
  IF current_user NOT IN ('authenticated', 'anon')
    AND COALESCE(
      NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
      claims ->> 'role',
      ''
    ) NOT IN ('authenticated', 'anon')
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    actor_id := COALESCE(
      NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), ''),
      claims ->> 'sub'
    )::uuid;
    IF actor_id IS NULL OR NEW.sender_id IS DISTINCT FROM actor_id THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Message sender must be the authenticated caller';
    END IF;
  ELSIF NEW.sender_id IS DISTINCT FROM OLD.sender_id THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'Message sender cannot be changed by an API caller';
  END IF;

  RETURN NEW;
END;
$function$;

-- Copy Auth state once. Rerunning after a successful apply preserves any
-- changes made to the profile since the move, even if Auth still has the old values.
DO $migration$
DECLARE
  flag_columns integer;
  editable_columns text;
BEGIN
  SELECT count(*) INTO flag_columns
  FROM pg_catalog.pg_attribute
  WHERE attrelid = 'public.profiles'::regclass AND NOT attisdropped
    AND attname IN ('must_change_password', 'coach_registration_pending');

  IF flag_columns = 0 THEN
    IF EXISTS (
      SELECT FROM auth.users AS account
      WHERE (account.raw_app_meta_data->'must_change_password' = 'true'::jsonb
          OR account.raw_app_meta_data->'coach_registration_pending' = 'true'::jsonb)
        AND NOT EXISTS (SELECT FROM public.profiles AS profile WHERE profile.id = account.id)
    ) THEN
      RAISE EXCEPTION 'An account with legacy setup state has no profile';
    END IF;

    ALTER TABLE public.profiles
      ADD COLUMN must_change_password boolean NOT NULL DEFAULT false,
      ADD COLUMN coach_registration_pending boolean NOT NULL DEFAULT false;

    UPDATE public.profiles AS profile
    SET must_change_password = COALESCE(account.raw_app_meta_data->'must_change_password' = 'true'::jsonb, false),
        coach_registration_pending = COALESCE(account.raw_app_meta_data->'coach_registration_pending' = 'true'::jsonb, false)
    FROM auth.users AS account
    WHERE profile.id = account.id
      AND (account.raw_app_meta_data->'must_change_password' = 'true'::jsonb
           OR account.raw_app_meta_data->'coach_registration_pending' = 'true'::jsonb);
  ELSIF flag_columns <> 2 THEN
    RAISE EXCEPTION 'Profile account state has a partial schema';
  END IF;

  -- Table-level grants would override column revokes. Keep all previously
  -- writable columns available under the same own-profile RLS and trigger.
  REVOKE INSERT, UPDATE ON public.profiles FROM authenticated;
  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(attname), ', ' ORDER BY attnum)
    INTO editable_columns
  FROM pg_catalog.pg_attribute
  WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped
    AND attname NOT IN ('must_change_password', 'coach_registration_pending');
  EXECUTE pg_catalog.format(
    'GRANT INSERT (%1$s), UPDATE (%1$s) ON public.profiles TO authenticated', editable_columns
  );
END;
$migration$;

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

DROP TRIGGER IF EXISTS on_auth_user_coach_registration ON auth.users;
DROP FUNCTION IF EXISTS public.mark_coach_registration_pending();

COMMIT;
