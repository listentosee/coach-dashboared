-- A signed-in coach can insert activity_logs rows under their own user ID.
-- These action names are written only by the workload roles (coach_app,
-- coach_admin, coach_student), so the session role may not write them.
-- Names a coach's own session writes (team_*, competitor_*, bulk_status_update,
-- profile_link_regenerated, certificate_generated, data_disclosed_game_platform)
-- cannot be reserved here.
DROP POLICY IF EXISTS authenticated_reserve_server_audit_actions ON public.activity_logs;
CREATE POLICY authenticated_reserve_server_audit_actions ON public.activity_logs
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    action NOT LIKE 'admin\_%'
    AND action NOT IN (
      'account_link_issued', 'student_account_activated', 'student_access_blocked',
      'student_archive_run', 'game_platform_saml_launch',
      'coach_registration_finalize_attempted',
      'agreement_sent', 'agreement_signed', 'agreement_viewed', 'agreement_voided',
      'consent_revoked', 'data_disclosed_zoho',
      'certificate_emailed', 'certificate_downloaded', 'certificate_survey_submitted',
      'coach_survey_emailed', 'coach_survey_in_app_message_sent', 'coach_survey_submitted'
    )
  );
