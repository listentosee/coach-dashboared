-- Fix: admin_set_coach_access read a record variable that is only assigned on
-- Disable. PL/pgSQL does not short-circuit `p_action = 'disable' AND rec.id IS NOT NULL`
-- for an unassigned record (SQLSTATE 55000), so revoke, restore and enable failed
-- with "Could not record this change." Scalars are NULL until assigned.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.admin_set_coach_access(p_actor uuid, p_coach uuid, p_action text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  access_state record;
  ended_link_id uuid;
  ended_head_coach_id uuid;
  ended_assistant_id uuid;
  ended_reason text;
BEGIN
  IF p_actor = p_coach OR NOT EXISTS (
    SELECT FROM public.profiles p WHERE p.id = p_actor AND p.role = 'admin' AND p.disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Coach access change not allowed';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('revoke', 'restore', 'disable', 'enable') THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Unknown coach access action';
  END IF;

  -- This update takes the profile lock used by roster writes, transfers and assistant designation.
  UPDATE public.profiles p
  SET is_approved = CASE p_action
        WHEN 'restore' THEN true
        WHEN 'enable' THEN p.is_approved
        ELSE false
      END,
      disabled_at = CASE p_action
        WHEN 'disable' THEN COALESCE(p.disabled_at, now())
        WHEN 'enable' THEN NULL
        ELSE p.disabled_at
      END
  WHERE p.id = p_coach AND p.role = 'coach'
    AND (p_action <> 'restore' OR p.disabled_at IS NULL)
  RETURNING p.is_approved, p.disabled_at INTO access_state;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF p_action = 'disable' THEN
    UPDATE public.coach_assistants link
    SET status = 'ended', ended_at = now(), ended_by = p_actor,
        end_reason = CASE WHEN link.head_coach_id = p_coach THEN 'head_disabled' ELSE 'admin' END
    WHERE (link.head_coach_id = p_coach OR link.assistant_id = p_coach)
      AND link.status IN ('invited', 'active')
    RETURNING link.id, link.head_coach_id, link.assistant_id, link.end_reason
      INTO ended_link_id, ended_head_coach_id, ended_assistant_id, ended_reason;
  END IF;

  BEGIN
    INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor, 'admin_coach_' || p_action, 'profiles', p_coach,
            jsonb_build_object('coach_id', p_coach));
    IF NOT FOUND THEN RAISE EXCEPTION 'Coach access audit row was skipped'; END IF;

    IF ended_link_id IS NOT NULL THEN
      INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
      VALUES (p_actor, 'coach_assistant_ended', 'coach_assistants', ended_link_id,
              jsonb_build_object('head_coach_id', ended_head_coach_id,
                                 'assistant_id', ended_assistant_id,
                                 'end_reason', ended_reason));
      IF NOT FOUND THEN RAISE EXCEPTION 'Assistant link audit row was skipped'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION USING ERRCODE = 'PCA01', MESSAGE = 'Could not record this change.';
  END;

  RETURN jsonb_build_object('is_approved', access_state.is_approved, 'disabled_at', access_state.disabled_at);
END;
$function$;

COMMIT;
