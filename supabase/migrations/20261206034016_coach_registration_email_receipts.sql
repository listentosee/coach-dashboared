BEGIN;

-- The registration finish route reads only delivery receipts for the verified
-- coach. Row access for this workload is constrained to the reserved action.
GRANT SELECT ON TABLE public.activity_logs TO coach_app;

DROP POLICY IF EXISTS coach_app_select_registration_email_receipts ON public.activity_logs;
CREATE POLICY coach_app_select_registration_email_receipts ON public.activity_logs
  FOR SELECT TO coach_app USING (action = 'coach_registration_email_sent');

-- Existing permissive authenticated INSERT policies still allow ordinary audit
-- events. This restriction keeps browser sessions from recording delivery.
DROP POLICY IF EXISTS authenticated_reserve_registration_email_receipts ON public.activity_logs;
CREATE POLICY authenticated_reserve_registration_email_receipts ON public.activity_logs
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (action <> 'coach_registration_email_sent');

COMMIT;
