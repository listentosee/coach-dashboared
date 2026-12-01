BEGIN;

CREATE FUNCTION public.mark_coach_registration_pending()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  -- Only Auth can create this row or write its application metadata. The form
  -- fields select the onboarding flow; they never update flags on an existing user.
  IF NEW.email IS NOT NULL
    AND NEW.email_confirmed_at IS NULL
    AND NEW.invited_at IS NULL
    AND NEW.raw_app_meta_data->>'provider' = 'email'
    AND NEW.raw_user_meta_data->>'organization_type' IS NOT NULL
    AND jsonb_typeof(NEW.raw_user_meta_data->'registration_meta') = 'object'
  THEN
    NEW.raw_app_meta_data := NEW.raw_app_meta_data ||
      '{"coach_registration_pending":true,"must_change_password":true}'::jsonb;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_coach_registration_pending() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER on_auth_user_coach_registration
BEFORE INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.mark_coach_registration_pending();

COMMIT;
