BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS released_email text;

CREATE OR REPLACE FUNCTION public.retire_assistant_profile(p_assistant uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  profile_role public.user_role;
  prior_released_email text;
  prior_monday_coach_id text;
BEGIN
  SELECT p.role, p.released_email, p.monday_coach_id
  INTO profile_role, prior_released_email, prior_monday_coach_id
  FROM public.profiles p WHERE p.id = p_assistant FOR UPDATE;

  IF profile_role IS DISTINCT FROM 'coach'::public.user_role OR prior_released_email IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Assistant account cannot be retired';
  END IF;

  UPDATE public.profiles
  SET released_email = email,
      email = 'retired-' || id::text || '@cyber-guild.org',
      disabled_at = COALESCE(disabled_at, now()),
      is_approved = false,
      monday_coach_id = NULL
  WHERE id = p_assistant;

  RETURN prior_monday_coach_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.designate_assistant(
  p_actor uuid,
  p_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  normalized_email text := lower(btrim(p_email));
  designated record;
BEGIN
  -- Serialize concurrent designations by this head coach.
  PERFORM p.id FROM public.profiles p WHERE p.id = p_actor FOR UPDATE;

  IF NOT EXISTS (SELECT FROM public.profiles p
      WHERE p.id = p_actor AND p.role = 'coach' AND p.disabled_at IS NULL)
     OR EXISTS (SELECT FROM public.coach_assistants link
      WHERE link.assistant_id = p_actor AND link.status IN ('invited', 'active')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Assistant designation not allowed';
  END IF;

  IF EXISTS (SELECT FROM public.coach_assistants link
      WHERE link.head_coach_id = p_actor AND link.status IN ('invited', 'active')) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'You already have an assistant coach. Remove them before adding another.';
  END IF;

  IF normalized_email IS NULL OR normalized_email = ''
     OR EXISTS (SELECT FROM public.profiles p
       WHERE lower(btrim(p.email)) = normalized_email AND NOT p.coach_registration_pending) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'That person cannot be added as an assistant coach.';
  END IF;

  BEGIN
    INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status)
    VALUES (p_actor, NULL, normalized_email, 'invited')
    RETURNING id, status INTO designated;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'That person cannot be added as an assistant coach.';
  END;

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (p_actor, 'coach_assistant_designated', 'coach_assistants', designated.id,
          jsonb_build_object('head_coach_id', p_actor));

  RETURN jsonb_build_object('link_id', designated.id, 'status', designated.status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.end_assistant(p_actor uuid, p_link_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  actor_role public.user_role;
  current_link record;
  retired_assistant_id uuid;
  released_monday_coach_id text;
BEGIN
  SELECT p.role INTO actor_role FROM public.profiles p WHERE p.id = p_actor AND p.disabled_at IS NULL;
  IF actor_role IS NULL
     OR NOT ((current_user = 'coach_app' AND actor_role = 'coach' AND p_reason = 'head_coach') IS TRUE
       OR (current_user = 'coach_admin' AND actor_role = 'admin' AND p_reason = 'admin') IS TRUE) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Assistant removal not allowed';
  END IF;

  SELECT link.head_coach_id, link.assistant_id, link.status INTO current_link
  FROM public.coach_assistants link WHERE link.id = p_link_id FOR UPDATE;
  IF NOT FOUND OR (actor_role = 'coach' AND current_link.head_coach_id <> p_actor) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Assistant removal not allowed';
  END IF;
  IF current_link.status = 'ended' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'There is no open assistant link';
  END IF;

  UPDATE public.coach_assistants
  SET status = 'ended', ended_at = now(), ended_by = p_actor, end_reason = p_reason
  WHERE id = p_link_id;

  IF current_link.status = 'active' AND current_link.assistant_id IS NOT NULL THEN
    retired_assistant_id := current_link.assistant_id;
    released_monday_coach_id := public.retire_assistant_profile(retired_assistant_id);
  END IF;

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (p_actor, 'coach_assistant_ended', 'coach_assistants', p_link_id,
          jsonb_build_object('head_coach_id', current_link.head_coach_id,
                             'assistant_id', current_link.assistant_id, 'end_reason', p_reason)
          || CASE WHEN retired_assistant_id IS NULL THEN '{}'::jsonb
             ELSE jsonb_build_object('assistant_disabled', true, 'released_monday_coach_id', released_monday_coach_id) END);
  RETURN jsonb_build_object('link_id', p_link_id, 'retired_assistant_id', retired_assistant_id);
END;
$function$;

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
  prior_link_status text;
  retired_assistant_id uuid;
  released_monday_coach_id text;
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
    AND (p_action <> 'enable' OR p.released_email IS NULL)
  RETURNING p.is_approved, p.disabled_at INTO access_state;
  IF NOT FOUND THEN
    IF p_action = 'enable' AND EXISTS (
      SELECT FROM public.profiles p WHERE p.id = p_coach AND p.role = 'coach' AND p.released_email IS NOT NULL
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'This assistant account was retired';
    END IF;
    RETURN NULL;
  END IF;

  IF p_action = 'disable' THEN
    WITH open_link AS (
      SELECT link.id, link.status
      FROM public.coach_assistants link
      WHERE (link.head_coach_id = p_coach OR link.assistant_id = p_coach)
        AND link.status IN ('invited', 'active')
      FOR UPDATE
    )
    UPDATE public.coach_assistants link
    SET status = 'ended', ended_at = now(), ended_by = p_actor,
        end_reason = CASE WHEN link.head_coach_id = p_coach THEN 'head_disabled' ELSE 'admin' END
    FROM open_link WHERE link.id = open_link.id
    RETURNING link.id, link.head_coach_id, link.assistant_id, link.end_reason, open_link.status
      INTO ended_link_id, ended_head_coach_id, ended_assistant_id, ended_reason, prior_link_status;

    IF prior_link_status = 'active' AND ended_assistant_id IS NOT NULL THEN
      retired_assistant_id := ended_assistant_id;
      released_monday_coach_id := public.retire_assistant_profile(retired_assistant_id);
    END IF;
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
                                 'end_reason', ended_reason)
              || CASE WHEN retired_assistant_id IS NULL THEN '{}'::jsonb
                 ELSE jsonb_build_object('assistant_disabled', true, 'released_monday_coach_id', released_monday_coach_id) END);
      IF NOT FOUND THEN RAISE EXCEPTION 'Assistant link audit row was skipped'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION USING ERRCODE = 'PCA01', MESSAGE = 'Could not record this change.';
  END;

  RETURN jsonb_build_object('is_approved', access_state.is_approved, 'disabled_at', access_state.disabled_at,
                            'retired_assistant_id', retired_assistant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_transfer_roster(p_actor uuid, p_from uuid, p_to uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  recipient_conflict constant text := 'Choose a coach who has finished registration and has no students or teams.';
  outgoing_link record;
  retired_assistant_id uuid;
  released_monday_coach_id text;
  assistant_outcome text := 'none';
  competitors_moved integer;
  teams_moved integer;
BEGIN
  IF NOT EXISTS (SELECT FROM public.profiles p
      WHERE p.id = p_actor AND p.role = 'admin' AND p.disabled_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Roster transfer not allowed';
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_from = p_to THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = recipient_conflict;
  END IF;

  PERFORM p.id FROM public.profiles p
  WHERE p.id IN (p_from, p_to) ORDER BY p.id FOR UPDATE;

  SELECT link.id, link.assistant_id, link.status INTO outgoing_link
  FROM public.coach_assistants link
  WHERE link.head_coach_id = p_from AND link.status IN ('invited', 'active')
  FOR UPDATE;

  IF NOT EXISTS (SELECT FROM public.profiles p WHERE p.id = p_from AND p.role = 'coach')
     OR NOT EXISTS (SELECT FROM public.profiles p
       WHERE p.id = p_to AND p.role = 'coach' AND p.disabled_at IS NULL
         AND NOT p.coach_registration_pending AND p.is_approved)
     OR EXISTS (SELECT FROM public.coach_assistants link
       WHERE link.assistant_id = p_to AND link.status IN ('invited', 'active'))
     OR EXISTS (SELECT FROM public.competitors c WHERE c.coach_id = p_to)
     OR EXISTS (SELECT FROM public.teams t WHERE t.coach_id = p_to) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = recipient_conflict;
  END IF;

  UPDATE public.competitors SET coach_id = p_to WHERE coach_id = p_from;
  GET DIAGNOSTICS competitors_moved = ROW_COUNT;
  UPDATE public.teams SET coach_id = p_to WHERE coach_id = p_from;
  GET DIAGNOSTICS teams_moved = ROW_COUNT;
  IF competitors_moved = 0 AND teams_moved = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'There is no roster to transfer';
  END IF;

  IF outgoing_link.id IS NOT NULL THEN
    UPDATE public.coach_assistants
    SET status = 'ended', ended_at = now(), ended_by = p_actor, end_reason = 'transfer'
    WHERE id = outgoing_link.id;
    assistant_outcome := 'transfer';

    IF outgoing_link.status = 'active' AND outgoing_link.assistant_id IS NOT NULL THEN
      retired_assistant_id := outgoing_link.assistant_id;
      released_monday_coach_id := public.retire_assistant_profile(retired_assistant_id);
      INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
      VALUES (p_actor, 'coach_assistant_ended', 'coach_assistants', outgoing_link.id,
              jsonb_build_object('head_coach_id', p_from, 'assistant_id', retired_assistant_id, 'end_reason', 'transfer',
                                 'assistant_disabled', true, 'released_monday_coach_id', released_monday_coach_id));
    END IF;
  END IF;
  UPDATE public.profiles SET is_approved = false WHERE id = p_from;

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (p_actor, 'admin_roster_transferred', 'profiles', p_from,
          jsonb_build_object('from_coach_id', p_from, 'to_coach_id', p_to,
                             'competitors_moved', competitors_moved, 'teams_moved', teams_moved,
                             'assistant_outcome', assistant_outcome));
  RETURN jsonb_build_object('competitors_moved', competitors_moved, 'teams_moved', teams_moved,
                            'assistant_outcome', assistant_outcome, 'retired_assistant_id', retired_assistant_id);
END;
$function$;

DROP FUNCTION IF EXISTS public.designate_assistant(uuid, text, uuid);

REVOKE ALL ON FUNCTION public.retire_assistant_profile(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.designate_assistant(uuid, text) FROM PUBLIC, anon, authenticated, service_role, coach_admin;
REVOKE ALL ON FUNCTION public.end_assistant(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_set_coach_access(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role, coach_app;
REVOKE ALL ON FUNCTION public.admin_transfer_roster(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, coach_app;

GRANT EXECUTE ON FUNCTION public.retire_assistant_profile(uuid) TO coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.designate_assistant(uuid, text) TO coach_app;
GRANT EXECUTE ON FUNCTION public.end_assistant(uuid, uuid, text) TO coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_set_coach_access(uuid, uuid, text) TO coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_transfer_roster(uuid, uuid, uuid) TO coach_admin;

COMMIT;
