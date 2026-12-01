BEGIN;

CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF (CASE TG_OP
    WHEN 'INSERT' THEN NEW.role IS DISTINCT FROM 'coach'::public.user_role
      OR NEW.is_approved IS TRUE
      OR NEW.monday_coach_id IS NOT NULL
    ELSE NEW.role IS DISTINCT FROM OLD.role
      OR NEW.is_approved IS DISTINCT FROM OLD.is_approved
      OR NEW.monday_coach_id IS DISTINCT FROM OLD.monday_coach_id
  END) THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'Profile authorization fields are server-managed';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_profile_privileged_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_profile_privileged_columns ON public.profiles;
CREATE TRIGGER guard_profile_privileged_columns
BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privileged_columns();

COMMIT;
