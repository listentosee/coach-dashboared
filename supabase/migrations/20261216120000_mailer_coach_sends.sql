-- Mailer coach sends: an admin emails and/or posts an inbox announcement to
-- enabled coaches from the Mailer. Spec: docs/superpowers/specs/2026-12-16-mailer-coach-sends-design.md

-- 1. Campaigns record their audience, channels and coach selection. send_email is
--    recorded for coach campaigns only; null means a competitor campaign.
ALTER TABLE public.competitor_announcement_campaigns
  ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'competitors',
  ADD COLUMN IF NOT EXISTS post_to_inbox boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS send_email boolean,
  ADD COLUMN IF NOT EXISTS coach_recipient_ids uuid[],
  ADD COLUMN IF NOT EXISTS inbox_conversation_id uuid REFERENCES public.conversations(id) ON DELETE SET NULL;

DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'campaigns_audience_check') THEN
    ALTER TABLE public.competitor_announcement_campaigns ADD CONSTRAINT campaigns_audience_check
      CHECK (audience IN ('competitors', 'coaches'));
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'campaigns_inbox_coaches_only') THEN
    ALTER TABLE public.competitor_announcement_campaigns ADD CONSTRAINT campaigns_inbox_coaches_only
      CHECK (NOT post_to_inbox OR audience = 'coaches');
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'campaigns_send_email_coaches_only') THEN
    ALTER TABLE public.competitor_announcement_campaigns ADD CONSTRAINT campaigns_send_email_coaches_only
      CHECK (send_email IS NULL OR audience = 'coaches');
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'campaigns_coach_ids_coaches_only') THEN
    ALTER TABLE public.competitor_announcement_campaigns ADD CONSTRAINT campaigns_coach_ids_coaches_only
      CHECK (coach_recipient_ids IS NULL OR audience = 'coaches');
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'campaigns_dashboard_competitors_only') THEN
    ALTER TABLE public.competitor_announcement_campaigns ADD CONSTRAINT campaigns_dashboard_competitors_only
      CHECK (NOT post_to_dashboard OR audience = 'competitors');
  END IF;
END;
$constraints$;

-- 2. Coach recipients mirror competitor recipients. Coach data only: the
--    student season archive does not touch this table.
CREATE TABLE IF NOT EXISTS public.coach_announcement_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.competitor_announcement_campaigns(id),
  coach_id uuid NOT NULL REFERENCES public.profiles(id),
  email text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CONSTRAINT coach_announcement_recipients_status_check
    CHECK (status IN ('queued', 'unconfirmed', 'delivered', 'bounced', 'dropped', 'blocked', 'skipped', 'failed')),
  skip_reason text,
  error text,
  opened_at timestamptz,
  clicked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coach_announcement_recipients_campaign_coach_key UNIQUE (campaign_id, coach_id)
);

CREATE INDEX IF NOT EXISTS idx_coach_announcement_recipients_campaign_status
  ON public.coach_announcement_recipients (campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_coach_announcement_recipients_coach_id
  ON public.coach_announcement_recipients (coach_id);

ALTER TABLE public.coach_announcement_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coach_announcement_recipients FROM PUBLIC, anon, authenticated, service_role;

-- The admin send creates rows; the email worker and SendGrid webhook move their status.
GRANT INSERT, SELECT, UPDATE ON TABLE public.coach_announcement_recipients TO coach_admin;
GRANT SELECT, UPDATE ON TABLE public.coach_announcement_recipients TO coach_app;

DROP POLICY IF EXISTS central_admin_insert_coach_announcement_recipients ON public.coach_announcement_recipients;
CREATE POLICY central_admin_insert_coach_announcement_recipients
  ON public.coach_announcement_recipients FOR INSERT TO coach_admin WITH CHECK (true);
DROP POLICY IF EXISTS central_admin_select_coach_announcement_recipients ON public.coach_announcement_recipients;
CREATE POLICY central_admin_select_coach_announcement_recipients
  ON public.coach_announcement_recipients FOR SELECT TO coach_admin USING (true);
DROP POLICY IF EXISTS central_admin_update_coach_announcement_recipients ON public.coach_announcement_recipients;
CREATE POLICY central_admin_update_coach_announcement_recipients
  ON public.coach_announcement_recipients FOR UPDATE TO coach_admin USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS central_app_select_coach_announcement_recipients ON public.coach_announcement_recipients;
CREATE POLICY central_app_select_coach_announcement_recipients
  ON public.coach_announcement_recipients FOR SELECT TO coach_app USING (true);
DROP POLICY IF EXISTS central_app_update_coach_announcement_recipients ON public.coach_announcement_recipients;
CREATE POLICY central_app_update_coach_announcement_recipients
  ON public.coach_announcement_recipients FOR UPDATE TO coach_app USING (true) WITH CHECK (true);

-- 3. Stats count the recipient table that matches the campaign's audience.
--    CREATE OR REPLACE keeps the existing coach_admin EXECUTE grant.
CREATE OR REPLACE FUNCTION public.get_campaign_stats(p_campaign_id uuid)
RETURNS TABLE (
  total_recipients bigint,
  total_unconfirmed bigint,
  total_delivered bigint,
  total_bounced bigint,
  total_dropped bigint,
  total_blocked bigint,
  total_skipped bigint,
  total_opened bigint,
  total_clicked bigint
)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
  WITH campaign AS (
    SELECT audience FROM competitor_announcement_campaigns WHERE id = p_campaign_id
  ), recipient AS (
    SELECT status, opened_at, clicked_at FROM competitor_announcement_recipients
    WHERE campaign_id = p_campaign_id AND (SELECT audience FROM campaign) = 'competitors'
    UNION ALL
    SELECT status, opened_at, clicked_at FROM coach_announcement_recipients
    WHERE campaign_id = p_campaign_id AND (SELECT audience FROM campaign) = 'coaches'
  )
  SELECT
    count(*)::bigint,
    count(*) FILTER (WHERE status = 'unconfirmed')::bigint,
    count(*) FILTER (WHERE status = 'delivered')::bigint,
    count(*) FILTER (WHERE status = 'bounced')::bigint,
    count(*) FILTER (WHERE status = 'dropped')::bigint,
    count(*) FILTER (WHERE status = 'blocked')::bigint,
    count(*) FILTER (WHERE status = 'skipped')::bigint,
    count(*) FILTER (WHERE opened_at IS NOT NULL)::bigint,
    count(*) FILTER (WHERE clicked_at IS NOT NULL)::bigint
  FROM recipient;
$$;

-- 4. Targeted inbox announcement. A definer is required: the conversation, its
--    members and the message must commit together, and the sender-binding
--    trigger needs the sender's membership before the message insert.
--    No default on p_recipient_ids, so two-argument calls keep resolving to
--    the existing all-coaches function.
CREATE OR REPLACE FUNCTION public.create_announcement_and_broadcast(p_title text, p_body text, p_recipient_ids uuid[])
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_conversation_id uuid;
  v_member_count integer;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Forbidden';
  end if;

  insert into public.conversations (type, title, created_by)
  values ('announcement', coalesce(p_title, 'Announcement'), auth.uid())
  returning id into v_conversation_id;

  -- add only the listed coaches who are enabled
  insert into public.conversation_members (conversation_id, user_id, role)
  select v_conversation_id, p.id, 'member'
  from public.profiles p
  where p.role = 'coach'
    and p.disabled_at is null
    and p.id = any(p_recipient_ids)
  on conflict do nothing;

  get diagnostics v_member_count = row_count;
  if v_member_count = 0 then
    raise exception 'No eligible recipients';
  end if;

  -- add admins too, to ensure visibility
  insert into public.conversation_members (conversation_id, user_id, role)
  select v_conversation_id, p.id, 'member'
  from public.profiles p
  where p.role = 'admin'
  on conflict do nothing;

  insert into public.messages (conversation_id, sender_id, body)
  values (v_conversation_id, auth.uid(), p_body);

  return v_conversation_id;
end;
$function$;

REVOKE ALL ON FUNCTION public.create_announcement_and_broadcast(text, text, uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.create_announcement_and_broadcast(text, text, uuid[]) TO authenticated;
