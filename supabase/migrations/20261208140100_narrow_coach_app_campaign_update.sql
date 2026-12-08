-- The email worker and the SendGrid webhook run as coach_app and only move a
-- campaign through its send states. Table-level UPDATE also covered the
-- dashboard publishing columns (post_to_dashboard, audience_coach_id,
-- published_at) and the message itself. Narrow it to the two state columns.
REVOKE UPDATE ON public.competitor_announcement_campaigns FROM coach_app;
GRANT UPDATE (status, completed_at) ON public.competitor_announcement_campaigns TO coach_app;

DO $guard$
BEGIN
  -- REVOKE is a silent no-op when another role made the grant. Fail instead.
  IF has_table_privilege('coach_app', 'public.competitor_announcement_campaigns', 'UPDATE') THEN
    RAISE EXCEPTION 'coach_app still holds table-level UPDATE on competitor_announcement_campaigns';
  END IF;
END
$guard$;
