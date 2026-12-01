BEGIN;

CREATE OR REPLACE FUNCTION public.caller_may_act_as(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(auth.role(), '') NOT IN ('authenticated', 'anon')
      OR COALESCE(auth.uid() = p_user_id, false);
$$;

REVOKE EXECUTE ON FUNCTION public.caller_may_act_as(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caller_may_act_as(uuid) TO authenticated, service_role;

-- Preserve the existing routines and bind their subject to the request caller.

CREATE OR REPLACE FUNCTION public.get_recent_messages_for_user(
  p_user_id uuid,
  p_limit_per_conversation integer DEFAULT 50
)
RETURNS TABLE (
  id uuid,
  conversation_id uuid,
  sender_id uuid,
  body text,
  created_at timestamptz,
  parent_message_id uuid,
  sender_name text,
  sender_email text,
  flagged boolean,
  archived_at timestamptz,
  high_priority boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  with convs as (
    select c.id
    from public.conversations c
    join public.conversation_members cm on cm.conversation_id = c.id
    where cm.user_id = p_user_id
      and public.caller_may_act_as(p_user_id)
  )
  select
    m.id,
    m.conversation_id,
    m.sender_id,
    m.body,
    m.created_at,
    m.parent_message_id,
    p.first_name || ' ' || p.last_name as sender_name,
    p.email as sender_email,
    coalesce(m.flagged, false) as flagged,
    m.archived_at,
    m.high_priority
  from convs c
  join lateral (
    select m.*, mus.flagged, mus.archived_at
    from public.messages m
    left join public.message_user_state mus
      on mus.message_id = m.id and mus.user_id = p_user_id
    where m.conversation_id = c.id
      and (mus.archived_at is null or mus.user_id is null)
    order by m.created_at desc
    limit least(greatest(coalesce(p_limit_per_conversation, 50), 1), 200)
  ) m on true
  join public.profiles p on p.id = m.sender_id;
$$;

CREATE OR REPLACE FUNCTION public.list_conversations_enriched(p_user_id uuid)
RETURNS TABLE (
  id uuid,
  type text,
  title text,
  created_by uuid,
  created_at timestamptz,
  unread_count int,
  last_message_at timestamptz,
  display_title text,
  all_archived boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  with base as (
    select c.id, c.type, c.title, c.created_by, c.created_at,
           cm.last_read_at
    from public.conversations c
    join public.conversation_members cm on cm.conversation_id = c.id
    where cm.user_id = p_user_id
      and public.caller_may_act_as(p_user_id)
  ),
  counts as (
    select b.id,
           count(m.id)::int as unread_count,
           max(m.created_at) as last_message_at
    from base b
    left join public.messages m on m.conversation_id = b.id
      and m.created_at > b.last_read_at
      and m.sender_id <> p_user_id
    group by b.id
  ),
  archive_state as (
    -- A conversation is archived when it has messages AND all of them are archived
    select b.id,
           count(m.id) as total_messages,
           count(mus.archived_at) as archived_messages
    from base b
    left join public.messages m on m.conversation_id = b.id
    left join public.message_user_state mus
      on mus.message_id = m.id and mus.user_id = p_user_id
    group by b.id
  )
  select
    b.id,
    b.type,
    b.title,
    b.created_by,
    b.created_at,
    coalesce(c.unread_count, 0) as unread_count,
    c.last_message_at,
    case
      when b.type = 'announcement' then coalesce(nullif(trim(b.title), ''), 'Announcement')
      when b.type = 'dm' then coalesce(
        (
          select nullif(trim(p.first_name || ' ' || p.last_name), '')
          from public.conversation_members cm
          join public.profiles p on p.id = cm.user_id
          where cm.conversation_id = b.id and cm.user_id <> p_user_id
          limit 1
        ),
        (
          select p.email
          from public.conversation_members cm
          join public.profiles p on p.id = cm.user_id
          where cm.conversation_id = b.id and cm.user_id <> p_user_id
          limit 1
        ),
        'Direct Message'
      )
      when b.type = 'group' then coalesce(
        nullif(trim(b.title), ''),
        (
          select string_agg(
            coalesce(nullif(trim(p.first_name || ' ' || p.last_name), ''), p.email),
            ', '
          )
          from public.conversation_members cm
          join public.profiles p on p.id = cm.user_id
          where cm.conversation_id = b.id and cm.user_id <> p_user_id
        ),
        'Group Conversation'
      )
      else coalesce(nullif(trim(b.title), ''), 'Conversation')
    end as display_title,
    -- all_archived: true when conversation has messages and every one is archived
    (a.total_messages > 0 and a.total_messages = a.archived_messages) as all_archived
  from base b
  left join counts c on c.id = b.id
  left join archive_state a on a.id = b.id;
$$;

CREATE OR REPLACE FUNCTION public.list_conversations_summary(p_user_id uuid)
RETURNS TABLE (
  id uuid,
  type text,
  title text,
  created_by uuid,
  created_at timestamptz,
  unread_count integer,
  last_message_at timestamptz,
  display_title text,
  last_message_body text,
  last_sender_name text,
  last_sender_email text,
  all_archived boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  with base as (
    select c.id, c.type, c.title, c.created_by, c.created_at,
           cm.last_read_at
    from public.conversations c
    join public.conversation_members cm on cm.conversation_id = c.id
    where cm.user_id = p_user_id
      and public.caller_may_act_as(p_user_id)
  ),
  counts as (
    select b.id,
           count(m.id)::int as unread_count,
           max(m.created_at) as last_message_at
    from base b
    left join public.messages m on m.conversation_id = b.id
      and m.created_at > b.last_read_at
      and m.sender_id <> p_user_id
    group by b.id
  ),
  last_msg as (
    select b.id as conversation_id,
           lm.id as message_id,
           lm.body as last_message_body,
           lm.sender_id as last_sender_id,
           lm.created_at as last_message_at
    from base b
    left join lateral (
      select m.id, m.body, m.sender_id, m.created_at
      from public.messages m
      where m.conversation_id = b.id
      order by m.created_at desc
      limit 1
    ) lm on true
  ),
  archive_state as (
    select b.id,
           count(m.id) as total_messages,
           count(mus.archived_at) as archived_messages
    from base b
    left join public.messages m on m.conversation_id = b.id
    left join public.message_user_state mus
      on mus.message_id = m.id and mus.user_id = p_user_id
    group by b.id
  )
  select
    b.id,
    b.type,
    b.title,
    b.created_by,
    b.created_at,
    coalesce(c.unread_count, 0) as unread_count,
    coalesce(lm.last_message_at, c.last_message_at) as last_message_at,
    case
      when b.type = 'announcement' then coalesce(nullif(trim(b.title), ''), 'Announcement')
      when b.type = 'dm' then coalesce(
        (
          select nullif(trim(p.first_name || ' ' || p.last_name), '')
          from public.conversation_members cm
          join public.profiles p on p.id = cm.user_id
          where cm.conversation_id = b.id and cm.user_id <> p_user_id
          limit 1
        ),
        (
          select p.email
          from public.conversation_members cm
          join public.profiles p on p.id = cm.user_id
          where cm.conversation_id = b.id and cm.user_id <> p_user_id
          limit 1
        ),
        'Direct Message'
      )
      when b.type = 'group' then coalesce(
        nullif(trim(b.title), ''),
        (
          select string_agg(
            coalesce(nullif(trim(p.first_name || ' ' || p.last_name), ''), p.email),
            ', '
          )
          from public.conversation_members cm
          join public.profiles p on p.id = cm.user_id
          where cm.conversation_id = b.id and cm.user_id <> p_user_id
        ),
        'Group Conversation'
      )
      else coalesce(nullif(trim(b.title), ''), 'Conversation')
    end as display_title,
    lm.last_message_body,
    (p.first_name || ' ' || p.last_name) as last_sender_name,
    p.email as last_sender_email,
    (a.total_messages > 0 and a.total_messages = a.archived_messages) as all_archived
  from base b
  left join counts c on c.id = b.id
  left join last_msg lm on lm.conversation_id = b.id
  left join public.profiles p on p.id = lm.last_sender_id
  left join archive_state a on a.id = b.id;
$$;

CREATE OR REPLACE FUNCTION public.list_conversations_with_unread(p_user_id uuid)
 RETURNS TABLE(id uuid, type text, title text, created_by uuid, created_at timestamp with time zone, unread_count integer, last_message_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with base as (
    select c.id, c.type, c.title, c.created_by, c.created_at,
           cm.last_read_at
    from public.conversations c
    join public.conversation_members cm on cm.conversation_id = c.id
    where cm.user_id = p_user_id
      and public.caller_may_act_as(p_user_id)
  ),
  counts as (
    -- Use count(m.id) so that conversations with no unread messages return 0, not 1
    select b.id, count(m.id)::int as unread_count,
           max(m.created_at) as last_message_at
    from base b
    left join public.messages m
      on m.conversation_id = b.id
     and m.created_at > b.last_read_at
     and m.sender_id <> p_user_id
    group by b.id
  )
  select b.id, b.type, b.title, b.created_by, b.created_at,
         coalesce(c.unread_count, 0) as unread_count,
         c.last_message_at
  from base b
  left join counts c on c.id = b.id
  order by coalesce(c.last_message_at, b.created_at) desc;
$function$;

CREATE OR REPLACE FUNCTION public.list_conversations_with_user_state(p_user_id uuid)
 RETURNS TABLE(id uuid, type text, title text, created_by uuid, created_at timestamp with time zone, unread_count integer, last_message_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH base AS (
    SELECT c.id, c.type, c.title, c.created_by, c.created_at,
           cm.last_read_at
    FROM public.conversations c
    JOIN public.conversation_members cm ON cm.conversation_id = c.id
    WHERE cm.user_id = p_user_id
      AND public.caller_may_act_as(p_user_id)
  ),
  counts AS (
    SELECT b.id, count(m.id)::int as unread_count,
           max(m.created_at) as last_message_at
    FROM base b
    LEFT JOIN public.messages m
      ON m.conversation_id = b.id
     AND m.created_at > b.last_read_at
     AND m.sender_id <> p_user_id
    GROUP BY b.id
  )
  SELECT b.id, b.type, b.title, b.created_by, b.created_at,
         COALESCE(c.unread_count, 0) as unread_count,
         c.last_message_at
  FROM base b
  LEFT JOIN counts c ON c.id = b.id
  ORDER BY COALESCE(c.last_message_at, b.created_at) DESC;
$function$;

CREATE OR REPLACE FUNCTION public.list_threads_for_user(
  p_user_id uuid,
  p_limit integer DEFAULT 500
)
RETURNS TABLE (
  conversation_id uuid,
  root_id uuid,
  sender_id uuid,
  created_at timestamptz,
  snippet text,
  reply_count integer,
  last_reply_at timestamptz,
  unread_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  with memberships as (
    select cm.conversation_id
    from public.conversation_members cm
    where cm.user_id = p_user_id
      and public.caller_may_act_as(p_user_id)
  ),
  roots as (
    select m.id as root_id,
           m.conversation_id,
           m.sender_id,
           m.created_at,
           m.body,
           coalesce(m.thread_reply_count, 0) as reply_count,
           m.thread_last_reply_at
    from public.messages m
    join memberships ms on ms.conversation_id = m.conversation_id
    where m.parent_message_id is null
  ),
  unreads as (
    select rt.root_id,
           count(m.id)::int as unread_count
    from roots rt
    join public.messages m on (m.id = rt.root_id or m.thread_root_id = rt.root_id)
    left join public.message_read_receipts r on r.message_id = m.id and r.user_id = p_user_id
    where m.sender_id <> p_user_id and r.id is null
    group by rt.root_id
  )
  select
    rt.conversation_id,
    rt.root_id,
    rt.sender_id,
    rt.created_at,
    left(regexp_replace(rt.body, '\n+', ' ', 'g'), 160) as snippet,
    rt.reply_count,
    rt.thread_last_reply_at as last_reply_at,
    coalesce(uw.unread_count, 0) as unread_count
  from roots rt
  left join unreads uw on uw.root_id = rt.root_id
  order by coalesce(rt.thread_last_reply_at, rt.created_at) desc
  limit least(greatest(coalesce(p_limit, 500), 1), 2000);
$$;

CREATE OR REPLACE FUNCTION public.search_drafts_for_user(
  p_user_id uuid,
  p_query text
)
RETURNS TABLE (
  id uuid,
  mode text,
  body text,
  subject text,
  dm_recipient_id uuid,
  recipient_name text,
  recipient_email text,
  updated_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    d.id,
    d.mode,
    d.body,
    d.subject,
    d.dm_recipient_id,
    COALESCE(p.first_name || ' ' || p.last_name, p.email) AS recipient_name,
    p.email AS recipient_email,
    d.updated_at
  FROM public.message_drafts d
  LEFT JOIN public.profiles p ON p.id = d.dm_recipient_id
  WHERE d.user_id = p_user_id
    AND public.caller_may_act_as(p_user_id)
    AND (
      d.subject ILIKE '%' || p_query || '%'
      OR d.body ILIKE '%' || p_query || '%'
      OR COALESCE(p.first_name || ' ' || p.last_name, p.email) ILIKE '%' || p_query || '%'
      OR p.email ILIKE '%' || p_query || '%'
    )
  ORDER BY d.updated_at DESC
  LIMIT 200;
$$;

CREATE OR REPLACE FUNCTION public.search_message_items(
  p_user_id uuid,
  p_query text,
  p_archived boolean DEFAULT false
)
RETURNS TABLE (
  id uuid,
  conversation_id uuid,
  sender_id uuid,
  body text,
  created_at timestamptz,
  parent_message_id uuid,
  thread_root_id uuid,
  sender_name text,
  sender_email text,
  conversation_title text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    m.id,
    m.conversation_id,
    m.sender_id,
    m.body,
    m.created_at,
    m.parent_message_id,
    m.thread_root_id,
    p.first_name || ' ' || p.last_name AS sender_name,
    p.email AS sender_email,
    c.title AS conversation_title
  FROM public.messages m
  JOIN public.conversations c ON c.id = m.conversation_id
  JOIN public.profiles p ON p.id = m.sender_id
  JOIN public.conversation_members cm ON cm.conversation_id = m.conversation_id
  LEFT JOIN public.message_user_state mus
    ON mus.message_id = m.id AND mus.user_id = p_user_id
  WHERE cm.user_id = p_user_id
    AND public.caller_may_act_as(p_user_id)
    AND (
      (p_archived = false AND (mus.archived_at IS NULL OR mus.user_id IS NULL))
      OR (p_archived = true AND mus.archived_at IS NOT NULL)
    )
    AND (
      m.body ILIKE '%' || p_query || '%'
      OR c.title ILIKE '%' || p_query || '%'
      OR (p.first_name || ' ' || p.last_name) ILIKE '%' || p_query || '%'
      OR p.email ILIKE '%' || p_query || '%'
    )
  ORDER BY m.created_at DESC
  LIMIT 500;
$$;

CREATE OR REPLACE FUNCTION public.count_unread_by_receipts(p_user_id uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(sum(t.cnt), 0)::int from (
    select count(*) as cnt
    from public.conversation_members cm
    join public.messages m on m.conversation_id = cm.conversation_id
    left join public.message_read_receipts r on r.message_id = m.id and r.user_id = p_user_id
    where cm.user_id = p_user_id
      and m.sender_id <> p_user_id
      and r.id is null
      and coalesce(
            nullif(m.metadata ->> 'private_to', '')::uuid,
            '00000000-0000-0000-0000-000000000000'::uuid
          ) in ('00000000-0000-0000-0000-000000000000'::uuid, p_user_id)
    group by cm.conversation_id
  ) as t
  having public.caller_may_act_as(p_user_id);
$function$;

CREATE OR REPLACE FUNCTION public.count_unread_messages(p_user_id uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(sum(t.cnt), 0)::int from (
    select count(*) as cnt
    from public.conversation_members cm
    join public.messages m on m.conversation_id = cm.conversation_id
    where cm.user_id = p_user_id
      and m.created_at > cm.last_read_at
      and m.sender_id <> p_user_id
    group by cm.conversation_id
  ) as t
  having public.caller_may_act_as(p_user_id);
$function$;

CREATE OR REPLACE FUNCTION public.archive_all_messages_in_conversation(
  p_conversation_id uuid,
  p_user_id uuid DEFAULT auth.uid()
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.caller_may_act_as(p_user_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Request is not authorized';
  END IF;

  -- Verify user has access to the conversation
  IF NOT EXISTS (
    SELECT 1 FROM public.conversation_members cm
    WHERE cm.conversation_id = p_conversation_id AND cm.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'Access denied: User is not a member of this conversation';
  END IF;

  -- Archive all messages in the conversation for this user
  INSERT INTO public.message_user_state (user_id, message_id, archived_at)
  SELECT p_user_id, m.id, NOW()
  FROM public.messages m
  WHERE m.conversation_id = p_conversation_id
  ON CONFLICT (user_id, message_id)
  DO UPDATE SET archived_at = NOW(), updated_at = NOW();

  -- Mark conversation as read so archived conversations show 0 unread
  UPDATE public.conversation_members
  SET last_read_at = NOW()
  WHERE conversation_id = p_conversation_id AND user_id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_archived_items(p_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, archived_at timestamp with time zone, archive_type text, archive_data jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id UUID;
BEGIN
  v_user_id := COALESCE(p_user_id, auth.uid());
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public.caller_may_act_as(v_user_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Request is not authorized';
  END IF;

  RETURN QUERY
  SELECT
    am.id,
    am.archived_at,
    (am.archive_data->>'type')::TEXT AS archive_type,
    am.archive_data
  FROM public.archived_messages am
  WHERE am.user_id = v_user_id
  ORDER BY am.archived_at DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_pinned_items(
  p_user_id UUID DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  conversation_id UUID,
  message_id UUID,
  pinned_at TIMESTAMPTZ,
  is_message_pin BOOLEAN
)
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID;
BEGIN
  v_user_id := COALESCE(p_user_id, auth.uid());
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public.caller_may_act_as(v_user_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Request is not authorized';
  END IF;

  RETURN QUERY
  SELECT
    pi.id,
    pi.conversation_id,
    pi.message_id,
    pi.pinned_at,
    (pi.message_id IS NOT NULL) AS is_message_pin
  FROM public.pinned_items pi
  WHERE pi.user_id = v_user_id
  ORDER BY pi.pinned_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_unread_counts(p_user_id uuid DEFAULT auth.uid())
 RETURNS TABLE(conversation_id uuid, unread_count integer, last_message_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with user_conversations as (
    select cm.conversation_id, cm.last_read_at
    from public.conversation_members cm
    where cm.user_id = p_user_id
      and public.caller_may_act_as(p_user_id)
  ),
  message_counts as (
    select m.conversation_id, count(*)::int as unread_count, max(m.created_at) as last_message_at
    from public.messages m
    inner join user_conversations uc on uc.conversation_id = m.conversation_id
    left join public.message_read_receipts r on r.message_id = m.id and r.user_id = p_user_id
    where m.sender_id != p_user_id and r.id is null and m.created_at > uc.last_read_at
    group by m.conversation_id
  )
  select uc.conversation_id, coalesce(mc.unread_count, 0) as unread_count, mc.last_message_at
  from user_conversations uc
  left join message_counts mc on mc.conversation_id = uc.conversation_id;
$function$;

CREATE OR REPLACE FUNCTION public.get_conversation_messages_with_state(
  p_conversation_id uuid,
  p_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  conversation_id uuid,
  sender_id uuid,
  body text,
  created_at timestamptz,
  parent_message_id uuid,
  sender_name text,
  sender_email text,
  read_at timestamptz,
  flagged boolean,
  archived_at timestamptz,
  is_sender boolean,
  high_priority boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    m.id,
    m.conversation_id,
    m.sender_id,
    m.body,
    m.created_at,
    m.parent_message_id,
    p.first_name || ' ' || p.last_name AS sender_name,
    p.email AS sender_email,
    NULL::TIMESTAMPTZ as read_at,
    COALESCE(mus.flagged, false) as flagged,
    mus.archived_at,
    m.sender_id = COALESCE(p_user_id, auth.uid()) as is_sender,
    m.high_priority
  FROM public.messages m
  JOIN public.profiles p ON p.id = m.sender_id
  LEFT JOIN public.message_user_state mus ON (
    mus.message_id = m.id AND mus.user_id = COALESCE(p_user_id, auth.uid())
  )
  WHERE m.conversation_id = p_conversation_id
    AND public.caller_may_act_as(COALESCE(p_user_id, auth.uid()))
    AND EXISTS (
      SELECT 1 FROM public.conversation_members cm
      WHERE cm.conversation_id = m.conversation_id
        AND cm.user_id = COALESCE(p_user_id, auth.uid())
    )
    AND (mus.archived_at IS NULL OR mus.user_id IS NULL)
  ORDER BY m.created_at ASC;
$$;

-- These maintenance and administrative RPCs run through trusted service clients.

DO $$
DECLARE
  signature text;
BEGIN
  FOR signature IN
    SELECT pg_catalog.format(
      '%I.%I(%s)', n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)
    )
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND p.proname IN (
        'job_queue_mark_succeeded', 'job_queue_mark_failed', 'job_queue_health',
        'get_recurring_jobs_to_enqueue', 'mark_recurring_job_enqueued', 'get_campaign_stats',
        'recompute_thread_roots', 'recompute_thread_stats',
        'create_cron_job', 'get_cron_jobs', 'get_cron_job_runs', 'toggle_cron_job', 'update_cron_schedule'
      )
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', signature);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', signature);
  END LOOP;
END
$$;

COMMIT;
