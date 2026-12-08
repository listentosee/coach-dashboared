\set ON_ERROR_STOP on
-- Run only on an isolated replay. All fixtures roll back.
BEGIN;

SELECT gen_random_uuid() AS coach, gen_random_uuid() AS admin \gset
INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES (:'coach', :'coach' || '@fixture.invalid', now(), '{"provider":"email"}', '{}'),
       (:'admin', :'admin' || '@fixture.invalid', now(), '{"provider":"email"}', '{}');
UPDATE public.profiles SET role = 'admin' WHERE id = :'admin';
SELECT set_config('reserve_audit.coach', :'coach', true),
       set_config('reserve_audit.admin', :'admin', true) \g /dev/null

DO $test$
DECLARE
  actor uuid;
  reserved text;
  allowed text;
BEGIN
  -- Neither a coach nor an admin session may write a reserved name.
  FOREACH actor IN ARRAY ARRAY[current_setting('reserve_audit.coach')::uuid, current_setting('reserve_audit.admin')::uuid] LOOP
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('role', 'authenticated', 'sub', actor)::text, true);
    SET LOCAL ROLE authenticated;
    FOREACH reserved IN ARRAY ARRAY[
      'admin_coach_disable', 'admin_coach_enable', 'admin_coach_restore', 'admin_coach_revoke',
      'admin_reset_coach_password', 'admin_generated_coach_access', 'admin_access', 'admin_anything_new',
      'account_link_issued', 'student_account_activated', 'student_access_blocked',
      'student_archive_run', 'game_platform_saml_launch', 'coach_registration_finalize_attempted',
      'agreement_sent', 'agreement_signed', 'agreement_viewed', 'agreement_voided',
      'consent_revoked', 'data_disclosed_zoho',
      'certificate_emailed', 'certificate_downloaded', 'certificate_survey_submitted',
      'coach_survey_emailed', 'coach_survey_in_app_message_sent', 'coach_survey_submitted'
    ] LOOP
      BEGIN
        INSERT INTO public.activity_logs (user_id, action) VALUES (actor, reserved);
        RAISE EXCEPTION 'A signed-in session wrote reserved action %', reserved;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END LOOP;
    -- Names the session legitimately writes stay open.
    FOREACH allowed IN ARRAY ARRAY[
      'team_created', 'team_deleted', 'team_member_added', 'team_member_removed',
      'competitor_created', 'competitor_updated', 'competitor_bulk_imported',
      'profile_link_regenerated', 'bulk_status_update', 'certificate_generated',
      'data_disclosed_game_platform', 'administrator_note'
    ] LOOP
      INSERT INTO public.activity_logs (user_id, action) VALUES (actor, allowed);
    END LOOP;
    RESET ROLE;
  END LOOP;

  -- The workload roles still write the reserved names.
  PERFORM set_config('request.jwt.claims', '{"role":"coach_admin"}', true);
  SET LOCAL ROLE coach_admin;
  INSERT INTO public.activity_logs (user_id, action)
  VALUES (current_setting('reserve_audit.admin')::uuid, 'admin_reset_coach_password');
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_app"}', true);
  SET LOCAL ROLE coach_app;
  INSERT INTO public.activity_logs (user_id, action)
  VALUES (current_setting('reserve_audit.coach')::uuid, 'agreement_signed');
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_student"}', true);
  SET LOCAL ROLE coach_student;
  INSERT INTO public.activity_logs (action) VALUES ('student_account_activated');
  RESET ROLE;
END;
$test$;

ROLLBACK;
