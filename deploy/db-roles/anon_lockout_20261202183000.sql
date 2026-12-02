-- Generated from the reviewed anon-lockout catalog and policy targets by scripts/db-roles/render-anon-lockout.ts.
-- SQL body SHA-256: d3141265a4726eaa27b3a1c6bb007984e225ba3017dbfc1fe487a05b21f0a62b
-- Reviewed production catalog ledger head: 20261202180000.
BEGIN;

SET LOCAL search_path = pg_catalog;
SET LOCAL standard_conforming_strings = on;

CREATE TEMP TABLE b3x_reviewed_routines (name text, arguments text, kind text, definer boolean) ON COMMIT DROP;
INSERT INTO b3x_reviewed_routines VALUES
  ('check_team_size', '', 'f', false),
  ('enforce_same_conversation', '', 'f', false),
  ('fetch_unread_alert_candidates', 'p_window_minutes integer, p_coach_id uuid, p_force boolean, p_roles text[]', 'f', false),
  ('generate_profile_update_token', '', 'f', false),
  ('handle_new_user', '', 'f', true),
  ('is_admin', 'uid uuid', 'f', false),
  ('job_queue_cleanup', 'p_max_age interval', 'f', false),
  ('job_queue_enqueue', 'p_task_type text, p_payload jsonb, p_run_at timestamp with time zone, p_max_attempts integer', 'f', false),
  ('mark_unread_alert_sent', 'p_coach_id uuid, p_unread_count integer', 'f', false),
  ('set_job_queue_settings_updated_at', '', 'f', false),
  ('set_job_queue_updated_at', '', 'f', false),
  ('set_profile_update_token_with_expiry', '', 'f', false),
  ('update_game_platform_sync_state_timestamp', '', 'f', false),
  ('update_message_drafts_updated_at', '', 'f', false),
  ('update_message_user_state_updated_at', '', 'f', false),
  ('update_thread_stats', '', 'f', false),
  ('update_updated_at_column', '', 'f', false);

CREATE TEMP TABLE b3x_reviewed_policies (
  relation_name text, policy_name text, command text, permissive boolean,
  old_roles text[], new_roles text[], using_expression text, check_expression text
) ON COMMIT DROP;
INSERT INTO b3x_reviewed_policies VALUES
  ('activity_logs', 'admins_can_insert_activity_logs', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, 'is_admin_user()'),
  ('activity_logs', 'admins_can_view_all_activity_logs', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('admin_alert_queue', 'admin_alert_queue_service_rw', '*', true,
    ARRAY['public']::text[], ARRAY['service_role']::text[], '(auth.role() = ''service_role''::text)', '(auth.role() = ''service_role''::text)'),
  ('agreements', 'admins_can_update_agreements', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('agreements', 'admins_can_view_all_agreements', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('agreements', 'coaches_can_update_agreements', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM competitors c
  WHERE ((c.id = agreements.competitor_id) AND (c.coach_id = auth.uid()))))', NULL),
  ('agreements', 'coaches_can_view_agreements', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM competitors c
  WHERE ((c.id = agreements.competitor_id) AND (c.coach_id = auth.uid()))))', NULL),
  ('agreements', 'service_role_full_access', '*', true,
    ARRAY['public']::text[], ARRAY['service_role']::text[], '(auth.role() = ''service_role''::text)', NULL),
  ('alert_log', 'alert_log_insert_service', 'a', true,
    ARRAY['public']::text[], ARRAY['service_role']::text[], NULL, '(auth.role() = ''service_role''::text)'),
  ('alert_log', 'alert_log_select_self', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(coach_id = auth.uid())', NULL),
  ('archived_messages', 'Users can delete their own archived items', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', NULL),
  ('archived_messages', 'Users can insert their own archived items', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, '(auth.uid() = user_id)'),
  ('archived_messages', 'Users can view their own archived items', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', NULL),
  ('competitor_announcement_campaigns', 'announcement_campaigns_admin_read', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '((auth.role() = ''authenticated''::text) AND is_admin_user())', NULL),
  ('competitor_announcement_campaigns', 'announcement_campaigns_service_role_full', '*', true,
    ARRAY['public']::text[], ARRAY['service_role']::text[], '(auth.role() = ''service_role''::text)', '(auth.role() = ''service_role''::text)'),
  ('competitor_announcement_recipients', 'announcement_recipients_admin_read', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '((auth.role() = ''authenticated''::text) AND is_admin_user())', NULL),
  ('competitor_announcement_recipients', 'announcement_recipients_service_role_full', '*', true,
    ARRAY['public']::text[], ARRAY['service_role']::text[], '(auth.role() = ''service_role''::text)', '(auth.role() = ''service_role''::text)'),
  ('competitor_certificates', 'admins_select_competitor_certificates', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND (p.role = ''admin''::user_role))))', NULL),
  ('competitor_certificates', 'coaches_select_own_competitor_certificates', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM competitors c
  WHERE ((c.id = competitor_certificates.competitor_id) AND (c.coach_id = auth.uid()))))', NULL),
  ('competitors', 'admins_can_delete_competitors', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('competitors', 'admins_can_insert_competitors', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, 'is_admin_user()'),
  ('competitors', 'admins_can_update_all_competitors', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('competitors', 'admins_can_view_all_competitors', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('competitors', 'coaches_can_update_own_competitors', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(coach_id = auth.uid())', NULL),
  ('competitors', 'coaches_can_view_own_competitors', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(coach_id = auth.uid())', NULL),
  ('conversation_members', 'convo_members_delete_admin', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', NULL),
  ('conversation_members', 'convo_members_insert_admin', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, 'is_admin(auth.uid())'),
  ('conversation_members', 'convo_members_select_admin', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', NULL),
  ('conversation_members', 'convo_members_select_self', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(user_id = auth.uid())', NULL),
  ('conversation_members', 'convo_members_update_admin', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', 'is_admin(auth.uid())'),
  ('conversation_members', 'convo_members_update_self_read', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(user_id = auth.uid())', '((user_id = auth.uid()) AND (role = ( SELECT conversation_members_1.role
   FROM conversation_members conversation_members_1
  WHERE ((conversation_members_1.conversation_id = conversation_members_1.conversation_id) AND (conversation_members_1.user_id = conversation_members_1.user_id)))) AND (NOT (muted_until IS DISTINCT FROM ( SELECT conversation_members_1.muted_until
   FROM conversation_members conversation_members_1
  WHERE ((conversation_members_1.conversation_id = conversation_members_1.conversation_id) AND (conversation_members_1.user_id = conversation_members_1.user_id))))))'),
  ('conversations', 'conversations_delete_admin', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', NULL),
  ('conversations', 'conversations_delete_allowed', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(is_admin(auth.uid()) OR (created_by = auth.uid()))', NULL),
  ('conversations', 'conversations_insert_admin', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, 'is_admin(auth.uid())'),
  ('conversations', 'conversations_insert_allowed', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, '((auth.uid() IS NOT NULL) AND (created_by = auth.uid()))'),
  ('conversations', 'conversations_select_admin', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', NULL),
  ('conversations', 'conversations_select_allowed', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '((EXISTS ( SELECT 1
   FROM conversation_members cm
  WHERE ((cm.conversation_id = conversations.id) AND (cm.user_id = auth.uid())))) OR is_admin(auth.uid()))', NULL),
  ('conversations', 'conversations_select_member', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM conversation_members m
  WHERE ((m.conversation_id = conversations.id) AND (m.user_id = auth.uid()))))', NULL),
  ('conversations', 'conversations_update_admin', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', 'is_admin(auth.uid())'),
  ('conversations', 'conversations_update_allowed', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(is_admin(auth.uid()) OR (created_by = auth.uid()))', NULL),
  ('game_platform_profiles', 'gp_profiles_coach_read', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(((coach_id IS NOT NULL) AND (coach_id = auth.uid())) OR ((competitor_id IS NOT NULL) AND (competitor_id IN ( SELECT competitors.id
   FROM competitors
  WHERE (competitors.coach_id = auth.uid())))))', NULL),
  ('game_platform_sync_events', 'gp_sync_events_profile_link', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(profile_id IN ( SELECT game_platform_profiles.id
   FROM game_platform_profiles
  WHERE ((game_platform_profiles.coach_id = auth.uid()) OR (game_platform_profiles.competitor_id IN ( SELECT competitors.id
           FROM competitors
          WHERE (competitors.coach_id = auth.uid()))))))', NULL),
  ('game_platform_teams', 'gp_teams_coach_insert', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, '(is_admin_user() OR (team_id IN ( SELECT teams.id
   FROM teams
  WHERE (teams.coach_id = auth.uid()))))'),
  ('game_platform_teams', 'gp_teams_coach_read', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(is_admin_user() OR (team_id IN ( SELECT teams.id
   FROM teams
  WHERE (teams.coach_id = auth.uid()))))', NULL),
  ('game_platform_teams', 'gp_teams_coach_update', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(is_admin_user() OR (team_id IN ( SELECT teams.id
   FROM teams
  WHERE (teams.coach_id = auth.uid()))))', '(is_admin_user() OR (team_id IN ( SELECT teams.id
   FROM teams
  WHERE (teams.coach_id = auth.uid()))))'),
  ('job_queue', 'job_queue_admin_modify', '*', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '((auth.role() = ''authenticated''::text) AND is_admin_user())', '((auth.role() = ''authenticated''::text) AND is_admin_user())'),
  ('job_queue', 'job_queue_admin_read', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '((auth.role() = ''authenticated''::text) AND is_admin_user())', NULL),
  ('job_queue', 'job_queue_service_role_full', '*', true,
    ARRAY['public']::text[], ARRAY['service_role']::text[], '(auth.role() = ''service_role''::text)', '(auth.role() = ''service_role''::text)'),
  ('message_drafts', 'Users can delete their own drafts', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', NULL),
  ('message_drafts', 'Users can insert their own drafts', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, '(auth.uid() = user_id)'),
  ('message_drafts', 'Users can update their own drafts', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', '(auth.uid() = user_id)'),
  ('message_drafts', 'Users can view their own drafts', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', NULL),
  ('message_read_receipts', 'Users can create their own read receipts', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, '((user_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM (messages m
     JOIN conversation_members cm ON ((cm.conversation_id = m.conversation_id)))
  WHERE ((m.id = message_read_receipts.message_id) AND (cm.user_id = auth.uid())))))'),
  ('message_read_receipts', 'Users can view read receipts in their conversations', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM (messages m
     JOIN conversation_members cm ON ((cm.conversation_id = m.conversation_id)))
  WHERE ((m.id = message_read_receipts.message_id) AND (cm.user_id = auth.uid()))))', NULL),
  ('message_user_state', 'Users can delete their own message state', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', NULL),
  ('message_user_state', 'Users can insert their own message state', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, '(auth.uid() = user_id)'),
  ('message_user_state', 'Users can update their own message state', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', '(auth.uid() = user_id)'),
  ('message_user_state', 'Users can view their own message state', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', NULL),
  ('messages', 'messages_delete_admin', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', NULL),
  ('messages', 'messages_insert_allowed', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, '(is_admin(auth.uid()) OR ((EXISTS ( SELECT 1
   FROM conversation_members m
  WHERE ((m.conversation_id = messages.conversation_id) AND (m.user_id = auth.uid()) AND ((m.muted_until IS NULL) OR (m.muted_until < now()))))) AND (( SELECT c.type
   FROM conversations c
  WHERE (c.id = messages.conversation_id)) = ANY (ARRAY[''dm''::text, ''group''::text]))))'),
  ('messages', 'messages_select_admin', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', NULL),
  ('messages', 'messages_select_member', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM conversation_members m
  WHERE ((m.conversation_id = messages.conversation_id) AND (m.user_id = auth.uid()))))', NULL),
  ('messages', 'messages_update_admin', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin(auth.uid())', 'is_admin(auth.uid())'),
  ('nice_framework_work_roles', 'allow_read', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'true', NULL),
  ('nice_framework_work_roles', 'allow_read_nice_work_roles', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'true', NULL),
  ('pinned_items', 'Users can delete their own pinned items', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', NULL),
  ('pinned_items', 'Users can insert their own pinned items', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, '(auth.uid() = user_id)'),
  ('pinned_items', 'Users can view their own pinned items', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = user_id)', NULL),
  ('profiles', 'Users can update own profile', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = id)', NULL),
  ('profiles', 'Users can view own profile', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(auth.uid() = id)', NULL),
  ('profiles', 'admins_can_view_all_profiles', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('survey_results', 'admins_select_survey_results', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND (p.role = ''admin''::user_role))))', NULL),
  ('survey_results', 'coaches_select_own_coach_survey_results', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '((type = ''coach''::text) AND (coach_profile_id = auth.uid()))', NULL),
  ('survey_results', 'coaches_select_own_competitor_survey_results', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '((type = ''competitor''::text) AND (competitor_id IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM competitors c
  WHERE ((c.id = survey_results.competitor_id) AND (c.coach_id = auth.uid())))))', NULL),
  ('team_image_candidates', 'admins_can_manage_team_image_candidates', '*', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND (p.role = ''admin''::user_role))))', '(EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND (p.role = ''admin''::user_role))))'),
  ('team_members', 'admins_can_delete_team_members', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('team_members', 'admins_can_insert_team_members', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, 'is_admin_user()'),
  ('team_members', 'admins_can_update_all_team_members', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('team_members', 'admins_can_view_all_team_members', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('teams', 'admins_can_delete_teams', 'd', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('teams', 'admins_can_insert_teams', 'a', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], NULL, 'is_admin_user()'),
  ('teams', 'admins_can_update_all_teams', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('teams', 'admins_can_view_all_teams', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], 'is_admin_user()', NULL),
  ('teams', 'coaches_can_update_own_teams', 'w', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(coach_id = auth.uid())', NULL),
  ('teams', 'coaches_can_view_own_teams', 'r', true,
    ARRAY['public']::text[], ARRAY['authenticated']::text[], '(coach_id = auth.uid())', NULL);

DO $preflight$
BEGIN
  IF current_user <> 'postgres'
    OR EXISTS (
      SELECT FROM pg_temp.b3x_reviewed_routines r
      WHERE NOT EXISTS (
        SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = r.name
          AND pg_get_function_identity_arguments(p.oid) = r.arguments AND p.proowner = 'postgres'::regrole
          AND p.prokind::text = r.kind AND p.prosecdef = r.definer
      )
    ) OR EXISTS (
      SELECT FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl
      WHERE p.pronamespace = 'public'::regnamespace AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
        AND (
          p.proowner <> 'postgres'::regrole OR acl.grantor <> 'postgres'::regrole OR acl.is_grantable
          OR NOT (
            EXISTS (SELECT FROM pg_temp.b3x_reviewed_routines r WHERE p.proname = r.name
              AND pg_get_function_identity_arguments(p.oid) = r.arguments)
            OR (p.proname = 'fetch_unread_alert_candidates' AND pg_get_function_identity_arguments(p.oid) = 'p_window_minutes integer, p_coach_id uuid, p_force boolean')
          )
        )
    ) OR EXISTS (
      SELECT FROM pg_class relation
      CROSS JOIN LATERAL aclexplode(relation.relacl) acl
      WHERE relation.relnamespace = 'public'::regnamespace AND relation.relkind IN ('r','p','v','m','f','S') AND acl.grantee = 0
    ) OR EXISTS (
      SELECT FROM pg_class relation JOIN pg_attribute col ON col.attrelid = relation.oid
      CROSS JOIN LATERAL aclexplode(col.attacl) acl
      WHERE relation.relnamespace = 'public'::regnamespace AND col.attnum > 0 AND NOT col.attisdropped AND acl.grantee = 0
    )
  THEN
    RAISE EXCEPTION 'Anonymous lockout catalog differs from reviewed prerequisites';
  END IF;
END;
$preflight$;

-- Record every effective allowed verb and grant option for the application
-- principals before mutations. The extra local-only overload does not carry
-- ambient rights forward to scoped roles.
CREATE TEMP VIEW b3x_preserved_effective_acl AS
WITH relevant_relations AS MATERIALIZED (
  SELECT oid, relkind FROM pg_class WHERE relnamespace = 'public'::regnamespace
    AND relkind IN ('r','p','v','m','f','S')
), preserved_roles(name) AS (VALUES ('authenticated'),('service_role'),('coach_app'),('coach_admin'),('coach_ingress'))
SELECT 'relation'::text scope, r.oid object_id, 0 column_no, subject.name role_name, operation.verb,
  has_table_privilege(subject.name, r.oid, operation.verb) allowed
FROM relevant_relations r CROSS JOIN preserved_roles subject
CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) v(verb)
CROSS JOIN LATERAL (VALUES (v.verb), (v.verb || ' WITH GRANT OPTION')) operation(verb)
WHERE r.relkind <> 'S'
UNION ALL
SELECT 'column', r.oid, a.attnum, subject.name, operation.verb,
  has_column_privilege(subject.name, r.oid, a.attnum, operation.verb)
FROM relevant_relations r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN preserved_roles subject
CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) v(verb)
CROSS JOIN LATERAL (VALUES (v.verb), (v.verb || ' WITH GRANT OPTION')) operation(verb)
WHERE r.relkind <> 'S'
UNION ALL
SELECT 'sequence', r.oid, 0, subject.name, operation.verb,
  has_sequence_privilege(subject.name, r.oid, operation.verb)
FROM relevant_relations r CROSS JOIN preserved_roles subject
CROSS JOIN unnest(ARRAY['SELECT','UPDATE','USAGE']) v(verb)
CROSS JOIN LATERAL (VALUES (v.verb), (v.verb || ' WITH GRANT OPTION')) operation(verb)
WHERE r.relkind = 'S'
UNION ALL
SELECT 'routine', p.oid, 0, subject.name, v.verb, has_function_privilege(subject.name, p.oid, v.verb)
FROM pg_proc p CROSS JOIN preserved_roles subject
CROSS JOIN unnest(ARRAY['EXECUTE','EXECUTE WITH GRANT OPTION']) v(verb)
WHERE p.pronamespace = 'public'::regnamespace
  AND NOT (subject.name IN ('coach_app','coach_admin','coach_ingress') AND p.proname = 'fetch_unread_alert_candidates'
    AND pg_get_function_identity_arguments(p.oid) = 'p_window_minutes integer, p_coach_id uuid, p_force boolean');

CREATE TEMP TABLE b3x_acl_before ON COMMIT DROP AS SELECT * FROM pg_temp.b3x_preserved_effective_acl;

DO $routines$
DECLARE
  reviewed record;
  observed record;
  role_name name;
BEGIN
  FOR reviewed IN SELECT * FROM pg_temp.b3x_reviewed_routines ORDER BY name, arguments LOOP
    SELECT p.oid, p.oid::regprocedure signature, p.proowner, p.proacl
    INTO STRICT observed FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = reviewed.name
      AND pg_get_function_identity_arguments(p.oid) = reviewed.arguments;
    FOREACH role_name IN ARRAY ARRAY['authenticated','service_role']::name[] LOOP
      IF NOT EXISTS (
        SELECT FROM aclexplode(observed.proacl) acl
        WHERE acl.grantee = to_regrole(role_name) AND acl.grantor = observed.proowner
          AND acl.privilege_type = 'EXECUTE' AND NOT acl.is_grantable
      ) THEN
        RAISE EXCEPTION 'Reviewed routine lost its existing signed-in or legacy EXECUTE privilege';
      END IF;
    END LOOP;
    IF EXISTS (SELECT FROM aclexplode(COALESCE(observed.proacl, acldefault('f',observed.proowner))) acl
      WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO coach_admin, coach_app, coach_ingress', observed.signature);
      EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', observed.signature);
    END IF;
    FOREACH role_name IN ARRAY ARRAY['coach_admin','coach_app','coach_ingress']::name[] LOOP
      IF NOT has_function_privilege(role_name,observed.oid,'EXECUTE') THEN
        RAISE EXCEPTION 'Reviewed routine workload EXECUTE preservation failed';
      END IF;
    END LOOP;
  END LOOP;

  -- Historical replay-only overload. It is absent in the reviewed production
  -- catalog and gains no named workload entry.
  FOR observed IN SELECT p.oid::regprocedure signature, p.proowner
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'fetch_unread_alert_candidates'
      AND pg_get_function_identity_arguments(p.oid) = 'p_window_minutes integer, p_coach_id uuid, p_force boolean'
  LOOP
    IF observed.proowner <> 'postgres'::regrole THEN RAISE EXCEPTION 'Unexpected replay-only routine owner'; END IF;
    EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', observed.signature);
  END LOOP;
END;
$routines$;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon;
REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA public FROM anon;

DO $columns$
DECLARE
  target record;
BEGIN
  FOR target IN SELECT r.relname, string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS column_names
    FROM pg_class r JOIN pg_attribute a ON a.attrelid = r.oid
    WHERE r.relnamespace = 'public'::regnamespace AND r.relkind IN ('r','p','v','m','f')
      AND a.attnum > 0 AND NOT a.attisdropped AND EXISTS (
        SELECT FROM aclexplode(a.attacl) acl WHERE acl.grantee = 'anon'::regrole
      )
    GROUP BY r.relname
  LOOP
    EXECUTE format('REVOKE ALL PRIVILEGES (%s) ON TABLE public.%I FROM anon', target.column_names, target.relname);
  END LOOP;
END;
$columns$;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL PRIVILEGES ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL PRIVILEGES ON SEQUENCES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;

DO $managed_creator$
BEGIN
  IF pg_has_role(current_user,'supabase_admin','USAGE') THEN
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL PRIVILEGES ON TABLES FROM anon;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL PRIVILEGES ON SEQUENCES FROM anon;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon;
  ELSE
    RAISE NOTICE 'Managed supabase_admin creator defaults require a separate authorized operator';
  END IF;
END;
$managed_creator$;

-- Match pg_policies deparsing used in the reviewed predicate inventory.
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $policies$
DECLARE
  reviewed record;
  observed record;
BEGIN
  FOR reviewed IN SELECT * FROM pg_temp.b3x_reviewed_policies ORDER BY relation_name,policy_name LOOP
    SELECT p.polcmd::text AS command, p.polpermissive, pg_get_expr(p.polqual,p.polrelid) AS using_expression,
      pg_get_expr(p.polwithcheck,p.polrelid) AS check_expression,
      ARRAY(SELECT CASE WHEN role_oid = 0 THEN 'public' ELSE pg_get_userbyid(role_oid)::text END
        FROM unnest(p.polroles) role_oid ORDER BY 1) AS roles
    INTO observed FROM pg_policy p JOIN pg_class r ON r.oid = p.polrelid
    WHERE r.relnamespace = 'public'::regnamespace AND r.relname = reviewed.relation_name AND p.polname = reviewed.policy_name;

    IF NOT FOUND OR observed.command IS DISTINCT FROM reviewed.command
      OR observed.polpermissive IS DISTINCT FROM reviewed.permissive
      OR observed.using_expression IS DISTINCT FROM reviewed.using_expression
      OR observed.check_expression IS DISTINCT FROM reviewed.check_expression
      OR (observed.roles IS DISTINCT FROM reviewed.old_roles AND observed.roles IS DISTINCT FROM reviewed.new_roles)
    THEN
      RAISE EXCEPTION 'Reviewed policy definition differs for %.%', reviewed.relation_name, reviewed.policy_name;
    END IF;
    IF observed.roles IS DISTINCT FROM reviewed.new_roles THEN
      EXECUTE format('ALTER POLICY %I ON public.%I TO %s', reviewed.policy_name, reviewed.relation_name,
        (SELECT string_agg(quote_ident(role_name), ', ') FROM unnest(reviewed.new_roles) role_name));
    END IF;
  END LOOP;
END;
$policies$;

SET LOCAL search_path = pg_catalog;

DO $view_identity$
BEGIN
  IF (SELECT count(*) FROM pg_class r WHERE r.relnamespace = 'public'::regnamespace
    AND r.relname IN ('coach_competitor_counts', 'comp_team_view', 'release_eligible_competitors', 'v_conversation_members_with_profile', 'v_messages_with_sender') AND r.relkind = 'v' AND r.relowner = 'postgres'::regrole) <> 5
  THEN
    RAISE EXCEPTION 'Reviewed public invoker view ownership or identity differs';
  END IF;
END;
$view_identity$;

ALTER VIEW public.coach_competitor_counts SET (security_invoker = true);
ALTER VIEW public.comp_team_view SET (security_invoker = true);
ALTER VIEW public.release_eligible_competitors SET (security_invoker = true);
ALTER VIEW public.v_conversation_members_with_profile SET (security_invoker = true);
ALTER VIEW public.v_messages_with_sender SET (security_invoker = true);

DROP EXTENSION IF EXISTS pg_graphql;

DO $verify$
BEGIN
  IF EXISTS (SELECT FROM pg_extension WHERE extname = 'pg_graphql')
    OR EXISTS (SELECT FROM pg_class r WHERE r.relnamespace = 'public'::regnamespace
      AND r.relname IN ('coach_competitor_counts', 'comp_team_view', 'release_eligible_competitors', 'v_conversation_members_with_profile', 'v_messages_with_sender')
      AND NOT EXISTS (SELECT FROM pg_options_to_table(r.reloptions) opt
        WHERE opt.option_name = 'security_invoker' AND opt.option_value::boolean))
  THEN
    RAISE EXCEPTION 'GraphQL retirement or view invoker assertion failed';
  END IF;

  IF EXISTS (
    SELECT FROM pg_class r WHERE r.relnamespace = 'public'::regnamespace AND CASE
      WHEN r.relkind = 'S' THEN has_sequence_privilege('anon',r.oid,'USAGE,SELECT,UPDATE')
      WHEN r.relkind IN ('r','p','v','m','f') THEN has_table_privilege('anon',r.oid,
        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
        OR has_any_column_privilege('anon',r.oid,'SELECT,INSERT,UPDATE,REFERENCES')
      ELSE false END
  ) OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND (has_function_privilege('anon',p.oid,'EXECUTE') OR EXISTS (
        SELECT FROM aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl WHERE acl.grantee = 0
      ))
  ) OR EXISTS (
    SELECT FROM pg_policy p JOIN pg_class r ON r.oid = p.polrelid
    WHERE r.relnamespace = 'public'::regnamespace AND p.polroles && ARRAY[0::oid,'anon'::regrole::oid]
  ) OR EXISTS (
    SELECT FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
    WHERE d.defaclnamespace = 'public'::regnamespace AND d.defaclrole = 'postgres'::regrole
      AND d.defaclobjtype IN ('r','S','f') AND acl.grantee = 'anon'::regrole
  ) THEN
    RAISE EXCEPTION 'Anonymous application privileges or policy targets remain';
  END IF;

  IF EXISTS (
    (SELECT * FROM pg_temp.b3x_acl_before EXCEPT SELECT * FROM pg_temp.b3x_preserved_effective_acl)
    UNION ALL
    (SELECT * FROM pg_temp.b3x_preserved_effective_acl EXCEPT SELECT * FROM pg_temp.b3x_acl_before)
  ) THEN
    RAISE EXCEPTION 'Signed-in, legacy, or scoped effective privileges changed';
  END IF;
END;
$verify$;

DROP VIEW pg_temp.b3x_preserved_effective_acl;
NOTIFY pgrst, 'reload schema';
COMMIT;
