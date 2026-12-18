BEGIN;

-- The score sync job runs as coach_app. It sends a student to the SkillBit
-- organization only after that student's first game sign-in, so it reads the
-- student launch records written by /api/game-platform/saml/launch. Row access
-- for this workload is limited to those records. The SELECT grant to coach_app
-- already exists (20261206034016); authenticated sessions cannot insert this
-- action (authenticated_reserve_server_audit_actions).
DROP POLICY IF EXISTS coach_app_select_student_game_launches ON public.activity_logs;
CREATE POLICY coach_app_select_student_game_launches ON public.activity_logs
  FOR SELECT TO coach_app
  USING (action = 'game_platform_saml_launch' AND entity_type = 'competitor');

COMMIT;
