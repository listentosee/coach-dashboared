BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.coach_is_disabled(p_profile_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT FROM public.profiles p WHERE p.id = p_profile_id AND p.disabled_at IS NOT NULL
  );
$function$;

REVOKE ALL ON FUNCTION public.coach_is_disabled(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guard_disable_requires_empty_roster()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF EXISTS (SELECT FROM public.competitors c WHERE c.coach_id = NEW.id)
     OR EXISTS (SELECT FROM public.teams t WHERE t.coach_id = NEW.id) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'Archive this coach''s students and teams before disabling. Revoke approval to block access now.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_disable_requires_empty_roster ON public.profiles;
CREATE TRIGGER guard_disable_requires_empty_roster
  BEFORE UPDATE OF disabled_at ON public.profiles
  FOR EACH ROW WHEN (OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL)
  EXECUTE FUNCTION public.guard_disable_requires_empty_roster();

CREATE OR REPLACE FUNCTION public.guard_owner_coach_enabled()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  coach_disabled_at timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.coach_id IS NOT DISTINCT FROM OLD.coach_id THEN
    RETURN NEW;
  END IF;

  -- Serialize ownership writes with updates to the coach's disabled_at.
  SELECT p.disabled_at INTO coach_disabled_at
  FROM public.profiles p
  WHERE p.id = NEW.coach_id
  FOR SHARE;

  IF coach_disabled_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Coach unavailable';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_owner_coach_enabled ON public.competitors;
CREATE TRIGGER guard_owner_coach_enabled
  BEFORE INSERT OR UPDATE OF coach_id ON public.competitors
  FOR EACH ROW EXECUTE FUNCTION public.guard_owner_coach_enabled();

DROP TRIGGER IF EXISTS guard_owner_coach_enabled ON public.teams;
CREATE TRIGGER guard_owner_coach_enabled
  BEFORE INSERT OR UPDATE OF coach_id ON public.teams
  FOR EACH ROW EXECUTE FUNCTION public.guard_owner_coach_enabled();

REVOKE EXECUTE ON FUNCTION public.guard_disable_requires_empty_roster() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.guard_owner_coach_enabled() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_announcement_and_broadcast(p_body text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_conversation_id uuid;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Forbidden';
  end if;

  insert into public.conversations (type, title, created_by)
  values ('announcement', 'Announcement', auth.uid())
  returning id into v_conversation_id;

  -- add enabled coaches as members
  insert into public.conversation_members (conversation_id, user_id, role)
  select v_conversation_id, p.id, 'member'
  from public.profiles p
  where p.role = 'coach'
    and p.disabled_at is null
  on conflict do nothing;

  -- add admins too, to ensure visibility
  insert into public.conversation_members (conversation_id, user_id, role)
  select v_conversation_id, p.id, 'member'
  from public.profiles p
  where p.role = 'admin'
  on conflict do nothing;

  -- insert the announcement message
  insert into public.messages (conversation_id, sender_id, body)
  values (v_conversation_id, auth.uid(), p_body);

  return v_conversation_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_announcement_and_broadcast(p_title text, p_body text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_conversation_id uuid;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Forbidden';
  end if;

  insert into public.conversations (type, title, created_by)
  values ('announcement', coalesce(p_title, 'Announcement'), auth.uid())
  returning id into v_conversation_id;

  -- add enabled coaches as members
  insert into public.conversation_members (conversation_id, user_id, role)
  select v_conversation_id, p.id, 'member'
  from public.profiles p
  where p.role = 'coach'
    and p.disabled_at is null
  on conflict do nothing;

  -- add admins too, to ensure visibility
  insert into public.conversation_members (conversation_id, user_id, role)
  select v_conversation_id, p.id, 'member'
  from public.profiles p
  where p.role = 'admin'
  on conflict do nothing;

  -- insert the announcement message
  insert into public.messages (conversation_id, sender_id, body)
  values (v_conversation_id, auth.uid(), p_body);

  return v_conversation_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_coaches_minimal()
 RETURNS TABLE(id uuid, first_name text, last_name text, email text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.id, p.first_name, p.last_name, p.email
  from public.profiles p
  where p.role = 'coach'
    and p.disabled_at is null;
$function$;

CREATE OR REPLACE FUNCTION public.list_users_minimal()
 RETURNS TABLE(id uuid, first_name text, last_name text, email text, role text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select p.id, p.first_name, p.last_name, p.email, p.role
  from public.profiles p
  where p.role in ('admin','coach')
    and p.disabled_at is null;
$function$;

CREATE OR REPLACE FUNCTION public.create_dm_conversation(p_other_user_id uuid, p_title text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_conversation_id UUID;
  v_current_user_id UUID;
BEGIN
  -- Get current user
  v_current_user_id := auth.uid();

  IF v_current_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_other_user_id IS NULL THEN
    RAISE EXCEPTION 'Other user ID is required';
  END IF;

  IF p_other_user_id = v_current_user_id THEN
    RAISE EXCEPTION 'Cannot create DM with self';
  END IF;

  IF public.coach_is_disabled(p_other_user_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Recipient unavailable';
  END IF;

  -- Create conversation
  INSERT INTO public.conversations (type, title, created_by)
  VALUES ('dm', p_title, v_current_user_id)
  RETURNING id INTO v_conversation_id;

  -- Add both users as members
  INSERT INTO public.conversation_members (conversation_id, user_id)
  VALUES
    (v_conversation_id, v_current_user_id),
    (v_conversation_id, p_other_user_id);

  RETURN v_conversation_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_or_get_dm(p_other_user_id uuid, p_title text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_self uuid := auth.uid();
  v_conversation_id uuid;
begin
  if v_self is null then
    raise exception 'Unauthorized';
  end if;
  if p_other_user_id is null then
    raise exception 'Missing target user';
  end if;
  if p_other_user_id = v_self then
    raise exception 'Cannot DM self';
  end if;

  if public.coach_is_disabled(p_other_user_id) then
    raise exception using errcode = '42501', message = 'Recipient unavailable';
  end if;

  -- Find an existing DM between the two users
  select c.id
    into v_conversation_id
  from public.conversations c
  join public.conversation_members m1 on m1.conversation_id = c.id and m1.user_id = v_self
  join public.conversation_members m2 on m2.conversation_id = c.id and m2.user_id = p_other_user_id
  where c.type = 'dm'
  limit 1;

  if v_conversation_id is not null then
    return v_conversation_id;
  end if;

  -- Create new DM conversation and add both users
  insert into public.conversations (type, title, created_by)
  values ('dm', p_title, v_self)
  returning id into v_conversation_id;

  insert into public.conversation_members (conversation_id, user_id, role)
  values (v_conversation_id, v_self, 'member'), (v_conversation_id, p_other_user_id, 'member')
  on conflict do nothing;

  return v_conversation_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_group_conversation(p_user_ids uuid[], p_title text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_conversation_id UUID;
  v_current_user_id UUID;
  v_user_id UUID;
BEGIN
  -- Get current user
  v_current_user_id := auth.uid();

  IF v_current_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_user_ids IS NULL OR array_length(p_user_ids, 1) = 0 THEN
    RAISE EXCEPTION 'At least one member is required';
  END IF;

  IF EXISTS (
    SELECT FROM unnest(p_user_ids) AS member(user_id)
    WHERE member.user_id <> v_current_user_id
      AND public.coach_is_disabled(member.user_id)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Recipient unavailable';
  END IF;

  -- Create conversation
  INSERT INTO public.conversations (type, title, created_by)
  VALUES ('group', p_title, v_current_user_id)
  RETURNING id INTO v_conversation_id;

  -- Add all members (including creator)
  FOREACH v_user_id IN ARRAY p_user_ids
  LOOP
    INSERT INTO public.conversation_members (conversation_id, user_id)
    VALUES (v_conversation_id, v_user_id)
    ON CONFLICT DO NOTHING;
  END LOOP;

  RETURN v_conversation_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_unread_alert_candidates(
  p_window_minutes integer DEFAULT 1440,
  p_coach_id uuid DEFAULT NULL,
  p_force boolean DEFAULT false,
  p_roles text[] DEFAULT ARRAY['coach']
)
RETURNS TABLE (
  coach_id uuid,
  email text,
  full_name text,
  first_name text,
  unread_count integer,
  email_alerts_enabled boolean,
  email_alert_address text,
  last_unread_alert_at timestamptz,
  last_unread_alert_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH recipients AS (
    SELECT p.*
    FROM public.profiles p
    WHERE (
      p_roles IS NULL
      OR array_length(p_roles, 1) IS NULL
      OR p.role::text = ANY(p_roles)
    )
      AND p.disabled_at IS NULL
      AND (p_coach_id IS NULL OR p.id = p_coach_id)
      AND public.caller_may_act_as(p.id)
  ),
  unread AS (
    SELECT
      p.id AS coach_id,
      p.email,
      p.full_name,
      p.first_name,
      (
        SELECT count(*)::integer
        FROM public.conversation_members cm
        JOIN public.messages m ON m.conversation_id = cm.conversation_id
        LEFT JOIN public.message_read_receipts r ON r.message_id = m.id AND r.user_id = p.id
        WHERE cm.user_id = p.id
          AND (cm.muted_until IS NULL OR cm.muted_until <= now())
          AND m.sender_id <> p.id
          AND r.id IS NULL
          AND COALESCE(
                NULLIF(m.metadata ->> 'private_to', '')::uuid,
                '00000000-0000-0000-0000-000000000000'::uuid
              ) IN ('00000000-0000-0000-0000-000000000000'::uuid, p.id)
      ) AS unread_count,
      p.email_alerts_enabled,
      p.email_alert_address,
      p.last_unread_alert_at,
      p.last_unread_alert_count
    FROM recipients p
  )
  SELECT *
  FROM unread
  WHERE unread_count > 0
    AND (
      p_force
      OR last_unread_alert_at IS NULL
      OR last_unread_alert_count IS NULL
      OR unread_count > last_unread_alert_count
      OR last_unread_alert_at < now() - make_interval(mins => COALESCE(p_window_minutes, 1440))
    )
  ORDER BY unread_count DESC;
$$;

-- Check the invariant after all three trigger statements have blocked concurrent writers.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT FROM public.profiles p
    WHERE p.disabled_at IS NOT NULL
      AND (EXISTS (SELECT FROM public.competitors c WHERE c.coach_id = p.id)
           OR EXISTS (SELECT FROM public.teams t WHERE t.coach_id = p.id))
  ) THEN
    RAISE EXCEPTION 'Disabled coaches must have an empty roster';
  END IF;
END;
$migration$;

COMMIT;
