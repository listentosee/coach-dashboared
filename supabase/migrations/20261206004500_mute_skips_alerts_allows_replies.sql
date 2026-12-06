-- Mute: a muted conversation no longer counts toward the unread email digest,
-- and muting no longer stops the member who muted from posting.
--
-- 1. messages_insert_allowed drops its muted_until clause. Roles, command and
--    the rest of the predicate are unchanged.
-- 2. fetch_unread_alert_candidates keeps its signature, return shape and
--    grants. It counts unread messages itself, skipping conversations the
--    recipient has muted, instead of calling count_unread_by_receipts and
--    count_unread_messages (no EXECUTE for coach_app or coach_admin in the
--    2026-12-05 production catalog). It runs as its owner, and
--    caller_may_act_as limits a signed-in caller to their own row, as the
--    count functions did before.
BEGIN;

SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $preflight$
DECLARE
  observed record;
BEGIN
  SELECT p.polcmd::text AS command, p.polpermissive,
    pg_get_expr(p.polwithcheck, p.polrelid) AS check_expression,
    ARRAY(SELECT pg_get_userbyid(role_oid)::text FROM unnest(p.polroles) role_oid ORDER BY 1) AS roles
  INTO observed
  FROM pg_policy p
  WHERE p.polrelid = 'public.messages'::regclass AND p.polname = 'messages_insert_allowed';

  IF NOT FOUND OR observed.command <> 'a' OR NOT observed.polpermissive
    OR observed.roles IS DISTINCT FROM ARRAY['authenticated']
    OR observed.check_expression NOT LIKE '(is_admin(auth.uid()) OR (%conversation_members m%dm%group%' THEN
    RAISE EXCEPTION 'messages_insert_allowed differs from the reviewed definition';
  END IF;
END;
$preflight$;

ALTER POLICY messages_insert_allowed ON public.messages
  WITH CHECK (
    public.is_admin(auth.uid())
    OR (
      EXISTS (
        SELECT 1 FROM public.conversation_members m
        WHERE m.conversation_id = messages.conversation_id
          AND m.user_id = auth.uid()
      )
      AND (SELECT c.type FROM public.conversations c WHERE c.id = messages.conversation_id)
        = ANY (ARRAY['dm'::text, 'group'::text])
    )
  );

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

-- CREATE OR REPLACE keeps the existing EXECUTE grants (authenticated,
-- coach_app, coach_admin); no grant changes here.

COMMIT;
