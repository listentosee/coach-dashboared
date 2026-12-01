BEGIN;

CREATE OR REPLACE FUNCTION public.guard_message_sender()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  actor_id uuid;
BEGIN
  -- Definer RPCs still carry the calling API session's JWT role.
  IF current_user NOT IN ('authenticated', 'anon')
    AND COALESCE(auth.role(), '') NOT IN ('authenticated', 'anon')
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    actor_id := auth.uid();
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

REVOKE ALL ON FUNCTION public.guard_message_sender() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_message_sender ON public.messages;
CREATE TRIGGER guard_message_sender
BEFORE INSERT OR UPDATE ON public.messages
FOR EACH ROW EXECUTE FUNCTION public.guard_message_sender();

COMMIT;
