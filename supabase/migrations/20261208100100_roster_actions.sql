BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.designate_assistant(
  p_actor uuid,
  p_email text,
  p_verified_profile_id uuid DEFAULT NULL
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
  -- Lock the same profile rows in the same order as the link guard and transfer.
  PERFORM p.id FROM public.profiles p
  WHERE p.id IN (p_actor, p_verified_profile_id) ORDER BY p.id FOR UPDATE;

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

  IF normalized_email IS NULL OR normalized_email = '' OR p_verified_profile_id = p_actor
     OR (p_verified_profile_id IS NOT NULL AND (
       NOT EXISTS (SELECT FROM public.profiles p
         WHERE p.id = p_verified_profile_id AND p.role = 'coach'
           AND p.disabled_at IS NULL AND NOT p.coach_registration_pending)
       OR EXISTS (SELECT FROM public.coach_assistants link
         WHERE (link.head_coach_id = p_verified_profile_id OR link.assistant_id = p_verified_profile_id)
           AND link.status IN ('invited', 'active'))
       OR EXISTS (SELECT FROM public.competitors c WHERE c.coach_id = p_verified_profile_id)
       OR EXISTS (SELECT FROM public.teams t WHERE t.coach_id = p_verified_profile_id)
     )) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'That person cannot be added as an assistant coach.';
  END IF;

  BEGIN
    INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status, activated_at)
    VALUES (
      p_actor, p_verified_profile_id, normalized_email,
      CASE WHEN p_verified_profile_id IS NULL THEN 'invited' ELSE 'active' END,
      CASE WHEN p_verified_profile_id IS NOT NULL THEN now() END
    )
    RETURNING id, status INTO designated;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'That person cannot be added as an assistant coach.';
  END;

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (p_actor, 'coach_assistant_designated', 'coach_assistants', designated.id,
          jsonb_build_object('head_coach_id', p_actor));

  IF designated.status = 'active' THEN
    INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
    VALUES (p_verified_profile_id, 'coach_assistant_activated', 'coach_assistants', designated.id,
            jsonb_build_object('head_coach_id', p_actor, 'assistant_id', p_verified_profile_id));
  END IF;

  RETURN jsonb_build_object('link_id', designated.id, 'status', designated.status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.activate_assistant_link(p_profile_id uuid, p_verified_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  candidate record;
BEGIN
  SELECT link.id, link.head_coach_id INTO candidate
  FROM public.coach_assistants link
  WHERE link.status = 'invited' AND link.invited_email = lower(btrim(p_verified_email));
  IF NOT FOUND THEN RETURN NULL; END IF;

  PERFORM p.id FROM public.profiles p
  WHERE p.id IN (candidate.head_coach_id, p_profile_id) ORDER BY p.id FOR UPDATE;

  IF NOT EXISTS (SELECT FROM public.profiles p
      WHERE p.id = p_profile_id AND p.role = 'coach' AND p.disabled_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Assistant activation not allowed';
  END IF;

  UPDATE public.coach_assistants link
  SET assistant_id = p_profile_id, status = 'active', activated_at = now()
  WHERE link.id = candidate.id AND link.status = 'invited'
    AND (link.assistant_id IS NULL OR link.assistant_id = p_profile_id);
  IF NOT FOUND THEN RETURN NULL; END IF;

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (p_profile_id, 'coach_assistant_activated', 'coach_assistants', candidate.id,
          jsonb_build_object('head_coach_id', candidate.head_coach_id, 'assistant_id', p_profile_id));
  RETURN jsonb_build_object('link_id', candidate.id, 'head_coach_id', candidate.head_coach_id);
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

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (p_actor, 'coach_assistant_ended', 'coach_assistants', p_link_id,
          jsonb_build_object('head_coach_id', current_link.head_coach_id,
                             'assistant_id', current_link.assistant_id, 'end_reason', p_reason));
  RETURN jsonb_build_object('link_id', p_link_id);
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
  promoted boolean := false;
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
  promoted := COALESCE(outgoing_link.status = 'active' AND outgoing_link.assistant_id = p_to, false);

  IF NOT EXISTS (SELECT FROM public.profiles p WHERE p.id = p_from AND p.role = 'coach')
     OR NOT EXISTS (SELECT FROM public.profiles p
       WHERE p.id = p_to AND p.role = 'coach' AND p.disabled_at IS NULL
         AND NOT p.coach_registration_pending AND (p.is_approved OR promoted))
     OR EXISTS (SELECT FROM public.coach_assistants link
       WHERE link.assistant_id = p_to AND link.status IN ('invited', 'active') AND NOT promoted)
     OR EXISTS (SELECT FROM public.competitors c WHERE c.coach_id = p_to)
     OR EXISTS (SELECT FROM public.teams t WHERE t.coach_id = p_to) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = recipient_conflict;
  END IF;

  -- End promotion first because open assistants cannot own roster rows.
  IF promoted THEN
    UPDATE public.coach_assistants
    SET status = 'ended', ended_at = now(), ended_by = p_actor, end_reason = 'promoted'
    WHERE id = outgoing_link.id;
    assistant_outcome := 'promoted';
  END IF;

  UPDATE public.competitors SET coach_id = p_to WHERE coach_id = p_from;
  GET DIAGNOSTICS competitors_moved = ROW_COUNT;
  UPDATE public.teams SET coach_id = p_to WHERE coach_id = p_from;
  GET DIAGNOSTICS teams_moved = ROW_COUNT;
  IF competitors_moved = 0 AND teams_moved = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'There is no roster to transfer';
  END IF;

  IF NOT promoted AND outgoing_link.id IS NOT NULL THEN
    UPDATE public.coach_assistants
    SET status = 'ended', ended_at = now(), ended_by = p_actor, end_reason = 'transfer'
    WHERE id = outgoing_link.id;
    assistant_outcome := 'transfer';
  END IF;

  IF promoted THEN
    UPDATE public.profiles SET is_approved = true WHERE id = p_to;
  END IF;
  UPDATE public.profiles SET is_approved = false WHERE id = p_from;

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (p_actor, 'admin_roster_transferred', 'profiles', p_from,
          jsonb_build_object('from_coach_id', p_from, 'to_coach_id', p_to,
                             'competitors_moved', competitors_moved, 'teams_moved', teams_moved,
                             'assistant_outcome', assistant_outcome));
  RETURN jsonb_build_object('competitors_moved', competitors_moved, 'teams_moved', teams_moved,
                            'assistant_outcome', assistant_outcome, 'promoted', promoted);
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
  ended_link record;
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
    RETURNING link.id, link.head_coach_id, link.assistant_id, link.end_reason INTO ended_link;
  END IF;

  BEGIN
    INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor, 'admin_coach_' || p_action, 'profiles', p_coach,
            jsonb_build_object('coach_id', p_coach));
    IF NOT FOUND THEN RAISE EXCEPTION 'Coach access audit row was skipped'; END IF;

    IF p_action = 'disable' AND ended_link.id IS NOT NULL THEN
      INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
      VALUES (p_actor, 'coach_assistant_ended', 'coach_assistants', ended_link.id,
              jsonb_build_object('head_coach_id', ended_link.head_coach_id,
                                 'assistant_id', ended_link.assistant_id,
                                 'end_reason', ended_link.end_reason));
      IF NOT FOUND THEN RAISE EXCEPTION 'Assistant link audit row was skipped'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION USING ERRCODE = 'PCA01', MESSAGE = 'Could not record this change.';
  END;

  RETURN jsonb_build_object('is_approved', access_state.is_approved, 'disabled_at', access_state.disabled_at);
END;
$function$;

REVOKE ALL ON FUNCTION public.designate_assistant(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.activate_assistant_link(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.end_assistant(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_transfer_roster(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_set_coach_access(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role, coach_app;

GRANT EXECUTE ON FUNCTION public.designate_assistant(uuid, text, uuid) TO coach_app;
GRANT EXECUTE ON FUNCTION public.activate_assistant_link(uuid, text) TO coach_app;
GRANT EXECUTE ON FUNCTION public.end_assistant(uuid, uuid, text) TO coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_transfer_roster(uuid, uuid, uuid) TO coach_admin;
GRANT EXECUTE ON FUNCTION public.admin_set_coach_access(uuid, uuid, text) TO coach_admin;


-- These lifecycle audit rows are written by the workload functions above.
DROP POLICY IF EXISTS authenticated_reserve_roster_audit_actions ON public.activity_logs;
CREATE POLICY authenticated_reserve_roster_audit_actions ON public.activity_logs
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (action NOT IN (
    'coach_assistant_designated', 'coach_assistant_activated',
    'coach_assistant_ended', 'admin_roster_transferred'
  ));


-- An assistant can delete a local team only before either sync binding exists.
DROP POLICY IF EXISTS authenticated_restrict_assistant_synced_team_delete ON public.teams;
CREATE POLICY authenticated_restrict_assistant_synced_team_delete ON public.teams
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (
    public.roster_owner_id() = auth.uid()
    OR (game_platform_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.game_platform_teams g
      WHERE g.team_id = teams.id AND g.synced_team_id IS NOT NULL
    ))
  );

COMMIT;
