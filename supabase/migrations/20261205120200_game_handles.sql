BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.game_handles (
  handle text PRIMARY KEY CHECK (handle ~ '^cg-[abcdefghjkmnpqrstuvwxyz23456789]{6}$'),
  owner_kind text NOT NULL CHECK (owner_kind IN ('competitor', 'coach')),
  owner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_kind, owner_id)
);

ALTER TABLE public.game_handles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.game_handles FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT, SELECT ON TABLE public.game_handles TO coach_app;

CREATE POLICY central_app_select_game_handles
  ON public.game_handles FOR SELECT TO coach_app USING (true);
CREATE POLICY central_app_insert_game_handles
  ON public.game_handles FOR INSERT TO coach_app WITH CHECK (true);

CREATE FUNCTION public.reject_game_handle_registry_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Game handle reservations are permanent';
END;
$function$;

REVOKE ALL ON FUNCTION public.reject_game_handle_registry_change() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER reject_game_handle_registry_change
BEFORE UPDATE OR DELETE OR TRUNCATE ON public.game_handles
FOR EACH STATEMENT EXECUTE FUNCTION public.reject_game_handle_registry_change();

ALTER TABLE public.competitors
  ADD COLUMN game_handle text UNIQUE REFERENCES public.game_handles(handle);

ALTER TABLE public.profiles
  ADD COLUMN game_handle text UNIQUE REFERENCES public.game_handles(handle);

-- The existing table-level coach_app UPDATE grants cover the new columns.
CREATE FUNCTION public.guard_game_handle_assignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.game_handle IS NOT NULL AND NEW.game_handle IS DISTINCT FROM OLD.game_handle THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Assigned game handles are immutable';
    END IF;

    IF NEW.game_handle IS NOT DISTINCT FROM OLD.game_handle AND NEW.id IS NOT DISTINCT FROM OLD.id THEN
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.game_handle IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.game_handles AS reservation
    WHERE reservation.handle = NEW.game_handle
      AND reservation.owner_kind = TG_ARGV[0]
      AND reservation.owner_id = NEW.id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'Game handle reservation does not match its owner';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_game_handle_assignment() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER guard_game_handle_assignment
BEFORE INSERT OR UPDATE OF game_handle, id ON public.competitors
FOR EACH ROW EXECUTE FUNCTION public.guard_game_handle_assignment('competitor');

CREATE TRIGGER guard_game_handle_assignment
BEFORE INSERT OR UPDATE OF game_handle, id ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.guard_game_handle_assignment('coach');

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
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;
    -- The existing set_profile_update_token trigger runs after this guard.
  ELSE
    IF ROW(
        NEW.participation_agreement_date, NEW.media_release_date, NEW.status, NEW.game_platform_id,
        NEW.parent_email_is_valid, NEW.parent_email_validated_at, NEW.parent_email_invalid_reason,
        NEW.profile_update_token, NEW.profile_update_token_expires, NEW.coach_id, NEW.game_handle
      ) IS DISTINCT FROM ROW(
        OLD.participation_agreement_date, OLD.media_release_date, OLD.status, OLD.game_platform_id,
        OLD.parent_email_is_valid, OLD.parent_email_validated_at, OLD.parent_email_invalid_reason,
        OLD.profile_update_token, OLD.profile_update_token_expires, OLD.coach_id, OLD.game_handle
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

COMMIT;
