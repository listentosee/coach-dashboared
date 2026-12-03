-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 766ef8217c4b5207092c802edd92bda72b9ad82be9153b20f588a4042b17862f
BEGIN;

SET LOCAL search_path = pg_catalog;

CREATE TEMP TABLE central_grants ON COMMIT DROP AS
SELECT * FROM (VALUES
  ('routine', 'public', 'fetch_unread_alert_candidates', 'integer, uuid, boolean, text[]', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'fetch_unread_alert_candidates', 'integer, uuid, boolean, text[]', 'EXECUTE', 'coach_app', NULL, NULL, NULL),
  ('routine', 'public', 'get_analytics_challenge_activity_monthly', '', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'get_campaign_stats', 'uuid', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'get_dashboard_category_totals', 'text[]', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'get_dashboard_category_totals', 'text[]', 'EXECUTE', 'coach_app', NULL, NULL, NULL),
  ('routine', 'public', 'get_work_based_learning_hours', 'text[], timestamptz, timestamptz, integer, integer, integer, integer, integer, text', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'get_work_based_learning_hours', 'text[], timestamptz, timestamptz, integer, integer, integer, integer, integer, text', 'EXECUTE', 'coach_app', NULL, NULL, NULL),
  ('routine', 'public', 'job_queue_claim', 'integer, interval', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'job_queue_claim', 'integer, interval', 'EXECUTE', 'coach_app', NULL, NULL, NULL),
  ('routine', 'public', 'job_queue_enqueue', 'text, jsonb, timestamptz, integer', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'job_queue_enqueue', 'text, jsonb, timestamptz, integer', 'EXECUTE', 'coach_app', NULL, NULL, NULL),
  ('routine', 'public', 'job_queue_mark_failed', 'uuid, text, integer', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'job_queue_mark_failed', 'uuid, text, integer', 'EXECUTE', 'coach_app', NULL, NULL, NULL),
  ('routine', 'public', 'job_queue_mark_succeeded', 'uuid, jsonb', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'job_queue_mark_succeeded', 'uuid, jsonb', 'EXECUTE', 'coach_app', NULL, NULL, NULL),
  ('routine', 'public', 'mark_unread_alert_sent', 'uuid, integer', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('routine', 'public', 'mark_unread_alert_sent', 'uuid, integer', 'EXECUTE', 'coach_app', NULL, NULL, NULL),
  ('routine', 'public', 'run_season_archive', 'text, boolean', 'EXECUTE', 'coach_admin', NULL, NULL, NULL),
  ('schema', NULL, 'storage', '', 'USAGE', 'coach_admin', NULL, NULL, NULL),
  ('schema', NULL, 'storage', '', 'USAGE', 'coach_app', NULL, NULL, NULL),
  ('storage', 'storage', 'objects', '', 'DELETE', 'coach_admin', 'signatures', 'd', 'central_admin_delete_signatures'),
  ('storage', 'storage', 'objects', '', 'DELETE', 'coach_admin', 'team-images', 'd', 'central_admin_delete_team_images'),
  ('storage', 'storage', 'objects', '', 'DELETE', 'coach_app', 'signatures', 'd', 'central_app_delete_signatures'),
  ('storage', 'storage', 'objects', '', 'DELETE', 'coach_app', 'team-images', 'd', 'central_app_delete_team_images'),
  ('storage', 'storage', 'objects', '', 'INSERT', 'coach_admin', 'competition-certificates', 'a', 'central_admin_insert_competition_certificates'),
  ('storage', 'storage', 'objects', '', 'INSERT', 'coach_admin', 'monday-cache', 'a', 'central_admin_insert_monday_cache'),
  ('storage', 'storage', 'objects', '', 'INSERT', 'coach_admin', 'signatures', 'a', 'central_admin_insert_signatures'),
  ('storage', 'storage', 'objects', '', 'INSERT', 'coach_admin', 'team-images', 'a', 'central_admin_insert_team_images'),
  ('storage', 'storage', 'objects', '', 'INSERT', 'coach_app', 'monday-cache', 'a', 'central_app_insert_monday_cache'),
  ('storage', 'storage', 'objects', '', 'INSERT', 'coach_app', 'signatures', 'a', 'central_app_insert_signatures'),
  ('storage', 'storage', 'objects', '', 'INSERT', 'coach_app', 'team-images', 'a', 'central_app_insert_team_images'),
  ('storage', 'storage', 'objects', '', 'SELECT', 'coach_admin', 'competition-certificates', 'r', 'central_admin_select_competition_certificates'),
  ('storage', 'storage', 'objects', '', 'SELECT', 'coach_admin', 'monday-cache', 'r', 'central_admin_select_monday_cache'),
  ('storage', 'storage', 'objects', '', 'SELECT', 'coach_admin', 'signatures', 'r', 'central_admin_select_signatures'),
  ('storage', 'storage', 'objects', '', 'SELECT', 'coach_admin', 'team-images', 'r', 'central_admin_select_team_images'),
  ('storage', 'storage', 'objects', '', 'SELECT', 'coach_app', 'competition-certificates', 'r', 'central_app_select_competition_certificates'),
  ('storage', 'storage', 'objects', '', 'SELECT', 'coach_app', 'monday-cache', 'r', 'central_app_select_monday_cache'),
  ('storage', 'storage', 'objects', '', 'SELECT', 'coach_app', 'signatures', 'r', 'central_app_select_signatures'),
  ('storage', 'storage', 'objects', '', 'SELECT', 'coach_app', 'team-images', 'r', 'central_app_select_team_images'),
  ('storage', 'storage', 'objects', '', 'UPDATE', 'coach_admin', 'competition-certificates', 'w', 'central_admin_update_competition_certificates'),
  ('storage', 'storage', 'objects', '', 'UPDATE', 'coach_admin', 'monday-cache', 'w', 'central_admin_update_monday_cache'),
  ('storage', 'storage', 'objects', '', 'UPDATE', 'coach_admin', 'signatures', 'w', 'central_admin_update_signatures'),
  ('storage', 'storage', 'objects', '', 'UPDATE', 'coach_admin', 'team-images', 'w', 'central_admin_update_team_images'),
  ('storage', 'storage', 'objects', '', 'UPDATE', 'coach_app', 'monday-cache', 'w', 'central_app_update_monday_cache'),
  ('storage', 'storage', 'objects', '', 'UPDATE', 'coach_app', 'signatures', 'w', 'central_app_update_signatures'),
  ('storage', 'storage', 'objects', '', 'UPDATE', 'coach_app', 'team-images', 'w', 'central_app_update_team_images'),
  ('table', 'public', 'activity_logs', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_activity_logs'),
  ('table', 'public', 'activity_logs', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_activity_logs'),
  ('table', 'public', 'admin_alert_queue', '', 'DELETE', 'coach_admin', NULL, 'd', 'central_admin_delete_admin_alert_queue'),
  ('table', 'public', 'admin_alert_queue', '', 'DELETE', 'coach_app', NULL, 'd', 'central_app_delete_admin_alert_queue'),
  ('table', 'public', 'admin_alert_queue', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_admin_alert_queue'),
  ('table', 'public', 'admin_alert_queue', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_admin_alert_queue'),
  ('table', 'public', 'admin_alert_queue', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_admin_alert_queue'),
  ('table', 'public', 'admin_alert_queue', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_admin_alert_queue'),
  ('table', 'public', 'admin_alert_queue', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_admin_alert_queue'),
  ('table', 'public', 'admin_alert_queue', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_admin_alert_queue'),
  ('table', 'public', 'agreements', '', 'DELETE', 'coach_admin', NULL, 'd', 'central_admin_delete_agreements'),
  ('table', 'public', 'agreements', '', 'DELETE', 'coach_app', NULL, 'd', 'central_app_delete_agreements'),
  ('table', 'public', 'agreements', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_agreements'),
  ('table', 'public', 'agreements', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_agreements'),
  ('table', 'public', 'agreements', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_agreements'),
  ('table', 'public', 'agreements', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_agreements'),
  ('table', 'public', 'agreements', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_agreements'),
  ('table', 'public', 'agreements', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_agreements'),
  ('table', 'public', 'alert_log', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_alert_log'),
  ('table', 'public', 'alert_log', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_alert_log'),
  ('table', 'public', 'analytics_share_links', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_analytics_share_links'),
  ('table', 'public', 'analytics_share_links', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_analytics_share_links'),
  ('table', 'public', 'analytics_share_links', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_analytics_share_links'),
  ('table', 'public', 'analytics_share_links', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_analytics_share_links'),
  ('table', 'public', 'analytics_share_links', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_analytics_share_links'),
  ('table', 'public', 'competitor_announcement_campaigns', '', 'DELETE', 'coach_admin', NULL, 'd', 'central_admin_delete_competitor_announcement_campaigns'),
  ('table', 'public', 'competitor_announcement_campaigns', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_competitor_announcement_campaigns'),
  ('table', 'public', 'competitor_announcement_campaigns', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_competitor_announcement_campaigns'),
  ('table', 'public', 'competitor_announcement_campaigns', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_competitor_announcement_campaigns'),
  ('table', 'public', 'competitor_announcement_campaigns', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_competitor_announcement_campaigns'),
  ('table', 'public', 'competitor_announcement_campaigns', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_competitor_announcement_campaigns'),
  ('table', 'public', 'competitor_announcement_recipients', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_competitor_announcement_recipients'),
  ('table', 'public', 'competitor_announcement_recipients', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_competitor_announcement_recipients'),
  ('table', 'public', 'competitor_announcement_recipients', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_competitor_announcement_recipients'),
  ('table', 'public', 'competitor_announcement_recipients', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_competitor_announcement_recipients'),
  ('table', 'public', 'competitor_announcement_recipients', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_competitor_announcement_recipients'),
  ('table', 'public', 'competitor_certificates', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_competitor_certificates'),
  ('table', 'public', 'competitor_certificates', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_competitor_certificates'),
  ('table', 'public', 'competitor_certificates', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_competitor_certificates'),
  ('table', 'public', 'competitor_certificates', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_competitor_certificates'),
  ('table', 'public', 'competitor_certificates', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_competitor_certificates'),
  ('table', 'public', 'competitors', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_competitors'),
  ('table', 'public', 'competitors', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_competitors'),
  ('table', 'public', 'competitors', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_competitors'),
  ('table', 'public', 'competitors', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_competitors'),
  ('table', 'public', 'conversation_members', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_conversation_members'),
  ('table', 'public', 'conversation_members', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_conversation_members'),
  ('table', 'public', 'game_platform_challenge_solves', '', 'DELETE', 'coach_admin', NULL, 'd', 'central_admin_delete_game_platform_challenge_solves'),
  ('table', 'public', 'game_platform_challenge_solves', '', 'DELETE', 'coach_app', NULL, 'd', 'central_app_delete_game_platform_challenge_solves'),
  ('table', 'public', 'game_platform_challenge_solves', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_game_platform_challenge_solves'),
  ('table', 'public', 'game_platform_challenge_solves', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_game_platform_challenge_solves'),
  ('table', 'public', 'game_platform_challenge_solves', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_game_platform_challenge_solves'),
  ('table', 'public', 'game_platform_challenge_solves', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_game_platform_challenge_solves'),
  ('table', 'public', 'game_platform_challenge_solves', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_game_platform_challenge_solves'),
  ('table', 'public', 'game_platform_challenge_solves', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_game_platform_challenge_solves'),
  ('table', 'public', 'game_platform_flash_ctf_events', '', 'DELETE', 'coach_admin', NULL, 'd', 'central_admin_delete_game_platform_flash_ctf_events'),
  ('table', 'public', 'game_platform_flash_ctf_events', '', 'DELETE', 'coach_app', NULL, 'd', 'central_app_delete_game_platform_flash_ctf_events'),
  ('table', 'public', 'game_platform_flash_ctf_events', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_game_platform_flash_ctf_events'),
  ('table', 'public', 'game_platform_flash_ctf_events', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_game_platform_flash_ctf_events'),
  ('table', 'public', 'game_platform_flash_ctf_events', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_game_platform_flash_ctf_events'),
  ('table', 'public', 'game_platform_flash_ctf_events', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_game_platform_flash_ctf_events'),
  ('table', 'public', 'game_platform_flash_ctf_events', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_game_platform_flash_ctf_events'),
  ('table', 'public', 'game_platform_flash_ctf_events', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_game_platform_flash_ctf_events'),
  ('table', 'public', 'game_platform_profiles', '', 'DELETE', 'coach_admin', NULL, 'd', 'central_admin_delete_game_platform_profiles'),
  ('table', 'public', 'game_platform_profiles', '', 'DELETE', 'coach_app', NULL, 'd', 'central_app_delete_game_platform_profiles'),
  ('table', 'public', 'game_platform_profiles', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_game_platform_profiles'),
  ('table', 'public', 'game_platform_profiles', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_game_platform_profiles'),
  ('table', 'public', 'game_platform_profiles', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_game_platform_profiles'),
  ('table', 'public', 'game_platform_profiles', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_game_platform_profiles'),
  ('table', 'public', 'game_platform_profiles', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_game_platform_profiles'),
  ('table', 'public', 'game_platform_profiles', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_game_platform_profiles'),
  ('table', 'public', 'game_platform_stats', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_game_platform_stats'),
  ('table', 'public', 'game_platform_stats', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_game_platform_stats'),
  ('table', 'public', 'game_platform_stats', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_game_platform_stats'),
  ('table', 'public', 'game_platform_stats', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_game_platform_stats'),
  ('table', 'public', 'game_platform_stats', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_game_platform_stats'),
  ('table', 'public', 'game_platform_stats', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_game_platform_stats'),
  ('table', 'public', 'game_platform_sync_runs', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_game_platform_sync_runs'),
  ('table', 'public', 'game_platform_sync_runs', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_game_platform_sync_runs'),
  ('table', 'public', 'game_platform_sync_runs', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_game_platform_sync_runs'),
  ('table', 'public', 'game_platform_sync_runs', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_game_platform_sync_runs'),
  ('table', 'public', 'game_platform_sync_runs', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_game_platform_sync_runs'),
  ('table', 'public', 'game_platform_sync_runs', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_game_platform_sync_runs'),
  ('table', 'public', 'game_platform_sync_state', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_game_platform_sync_state'),
  ('table', 'public', 'game_platform_sync_state', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_game_platform_sync_state'),
  ('table', 'public', 'game_platform_sync_state', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_game_platform_sync_state'),
  ('table', 'public', 'game_platform_sync_state', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_game_platform_sync_state'),
  ('table', 'public', 'game_platform_sync_state', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_game_platform_sync_state'),
  ('table', 'public', 'game_platform_sync_state', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_game_platform_sync_state'),
  ('table', 'public', 'game_platform_teams', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_game_platform_teams'),
  ('table', 'public', 'game_platform_teams', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_game_platform_teams'),
  ('table', 'public', 'game_platform_teams', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_game_platform_teams'),
  ('table', 'public', 'game_platform_teams', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_game_platform_teams'),
  ('table', 'public', 'game_platform_teams', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_game_platform_teams'),
  ('table', 'public', 'game_platform_teams', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_game_platform_teams'),
  ('table', 'public', 'job_queue_settings', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_job_queue_settings'),
  ('table', 'public', 'job_queue_settings', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_job_queue_settings'),
  ('table', 'public', 'job_queue', '', 'DELETE', 'coach_admin', NULL, 'd', 'central_admin_delete_job_queue'),
  ('table', 'public', 'job_queue', '', 'DELETE', 'coach_app', NULL, 'd', 'central_app_delete_job_queue'),
  ('table', 'public', 'job_queue', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_job_queue'),
  ('table', 'public', 'job_queue', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_job_queue'),
  ('table', 'public', 'job_queue', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_job_queue'),
  ('table', 'public', 'job_queue', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_job_queue'),
  ('table', 'public', 'job_queue', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_job_queue'),
  ('table', 'public', 'job_queue', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_job_queue'),
  ('table', 'public', 'job_worker_runs', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_job_worker_runs'),
  ('table', 'public', 'job_worker_runs', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_job_worker_runs'),
  ('table', 'public', 'job_worker_runs', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_job_worker_runs'),
  ('table', 'public', 'job_worker_runs', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_job_worker_runs'),
  ('table', 'public', 'job_worker_runs', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_job_worker_runs'),
  ('table', 'public', 'job_worker_runs', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_job_worker_runs'),
  ('table', 'public', 'message_read_receipts', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_message_read_receipts'),
  ('table', 'public', 'message_read_receipts', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_message_read_receipts'),
  ('table', 'public', 'message_read_receipts', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_message_read_receipts'),
  ('table', 'public', 'message_read_receipts', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_message_read_receipts'),
  ('table', 'public', 'message_read_receipts', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_message_read_receipts'),
  ('table', 'public', 'message_read_receipts', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_message_read_receipts'),
  ('table', 'public', 'message_user_state', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_message_user_state'),
  ('table', 'public', 'message_user_state', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_message_user_state'),
  ('table', 'public', 'nice_framework_work_roles', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_nice_framework_work_roles'),
  ('table', 'public', 'nice_framework_work_roles', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_nice_framework_work_roles'),
  ('table', 'public', 'nice_framework_work_roles', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_nice_framework_work_roles'),
  ('table', 'public', 'profiles', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_profiles'),
  ('table', 'public', 'profiles', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_profiles'),
  ('table', 'public', 'profiles', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_profiles'),
  ('table', 'public', 'profiles', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_profiles'),
  ('table', 'public', 'profiles', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_profiles'),
  ('table', 'public', 'profiles', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_profiles'),
  ('table', 'public', 'survey_results', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_survey_results'),
  ('table', 'public', 'survey_results', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_survey_results'),
  ('table', 'public', 'survey_results', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_survey_results'),
  ('table', 'public', 'survey_results', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_survey_results'),
  ('table', 'public', 'survey_results', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_survey_results'),
  ('table', 'public', 'survey_results', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_survey_results'),
  ('table', 'public', 'team_image_candidates', '', 'INSERT', 'coach_admin', NULL, 'a', 'central_admin_insert_team_image_candidates'),
  ('table', 'public', 'team_image_candidates', '', 'INSERT', 'coach_app', NULL, 'a', 'central_app_insert_team_image_candidates'),
  ('table', 'public', 'team_image_candidates', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_team_image_candidates'),
  ('table', 'public', 'team_image_candidates', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_team_image_candidates'),
  ('table', 'public', 'team_image_candidates', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_team_image_candidates'),
  ('table', 'public', 'team_image_candidates', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_team_image_candidates'),
  ('table', 'public', 'team_members', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_team_members'),
  ('table', 'public', 'team_members', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_team_members'),
  ('table', 'public', 'teams', '', 'SELECT', 'coach_admin', NULL, 'r', 'central_admin_select_teams'),
  ('table', 'public', 'teams', '', 'SELECT', 'coach_app', NULL, 'r', 'central_app_select_teams'),
  ('table', 'public', 'teams', '', 'UPDATE', 'coach_admin', NULL, 'w', 'central_admin_update_teams'),
  ('table', 'public', 'teams', '', 'UPDATE', 'coach_app', NULL, 'w', 'central_app_update_teams'),
  ('view', 'public', 'coach_competitor_counts', '', 'SELECT', 'coach_admin', NULL, 'r', NULL)
) manifest(kind, schema_name, object_name, arguments, privilege, role_name, bucket, command, policy_name);

-- Keep a catalog-only baseline in this transaction. Outside the explicit
-- central grant set, ACLs and policies must compare byte-for-byte afterward.
CREATE TEMP TABLE central_acl_before ON COMMIT DROP AS
SELECT 'relation'::text AS kind, c.oid AS object_id, 0::integer AS column_id, acl.grantor, acl.grantee,
  acl.privilege_type, acl.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner))) acl
WHERE n.nspname IN ('public','storage') AND c.relkind IN ('r','p','v','m','f','S')
UNION ALL
SELECT 'column', c.oid, a.attnum, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN LATERAL aclexplode(a.attacl) acl
WHERE n.nspname IN ('public','storage')
UNION ALL
SELECT 'routine', p.oid, 0, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl
WHERE n.nspname IN ('public','storage')
UNION ALL
SELECT 'schema', n.oid, 0, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_namespace n
CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n',n.nspowner))) acl
WHERE n.nspname IN ('public','storage');

CREATE TEMP TABLE central_policy_before ON COMMIT DROP AS
SELECT p.oid, p.polrelid, p.polname, p.polcmd, p.polroles, p.polpermissive,
  pg_get_expr(p.polqual,p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck,p.polrelid) AS check_expr
FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public','storage');

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class c WHERE c.oid = to_regclass('storage.objects') AND c.relrowsecurity
      AND NOT c.relforcerowsecurity AND (c.relowner = 'postgres'::regrole OR COALESCE(
        (NULLIF(current_setting('supautils.policy_grants', true), '')::jsonb->'postgres') ? 'storage.objects', false
      ))
  ) OR EXISTS (
    SELECT FROM pg_temp.central_grants g LEFT JOIN pg_class c
      ON c.oid = to_regclass(format('%I.%I', g.schema_name, g.object_name))
    WHERE g.kind IN ('table','view') AND (
      c.oid IS NULL OR c.relowner <> 'postgres'::regrole
      OR (g.kind = 'table' AND (c.relkind NOT IN ('r','p') OR NOT c.relrowsecurity OR c.relforcerowsecurity))
      OR (g.kind = 'view' AND (c.relkind <> 'v' OR NOT COALESCE(c.reloptions @> ARRAY['security_invoker=true'], false)))
    )
  ) OR EXISTS (
    SELECT FROM pg_temp.central_grants g LEFT JOIN pg_proc p
      ON p.oid = to_regprocedure(format('%I.%I(%s)', g.schema_name, g.object_name, g.arguments))
    WHERE g.kind = 'routine' AND (p.oid IS NULL OR p.prokind <> 'f' OR p.proowner <> 'postgres'::regrole)
  ) OR EXISTS (
    SELECT FROM pg_roles r WHERE r.rolname IN ('coach_app','coach_admin') AND (
      r.rolbypassrls OR r.rolsuper OR r.rolcanlogin OR pg_has_role(r.oid,'anon','MEMBER')
      OR pg_has_role(r.oid,'authenticated','MEMBER') OR pg_has_role(r.oid,'service_role','MEMBER')
    )
  ) OR NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = to_regprocedure('public.guard_competitor_server_owned_writes()')
      AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef AND p.prosrc IN (
        $old_guard$
BEGIN
  -- A verified human session is still the DB actor in a Next.js server route.
  IF current_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.participation_agreement_date IS NOT NULL
      OR NEW.media_release_date IS NOT NULL
      OR NEW.status IS DISTINCT FROM 'pending'
      OR NEW.game_platform_id IS NOT NULL
      OR NEW.parent_email_is_valid IS NOT NULL
      OR NEW.parent_email_validated_at IS NOT NULL
      OR NEW.parent_email_invalid_reason IS NOT NULL
      OR NEW.profile_update_token IS NOT NULL
      OR NEW.profile_update_token_expires IS NOT NULL
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;
    -- The existing set_profile_update_token trigger runs after this guard.
  ELSE
    IF ROW(
        NEW.participation_agreement_date, NEW.media_release_date, NEW.status, NEW.game_platform_id,
        NEW.parent_email_is_valid, NEW.parent_email_validated_at, NEW.parent_email_invalid_reason,
        NEW.profile_update_token, NEW.profile_update_token_expires, NEW.coach_id
      ) IS DISTINCT FROM ROW(
        OLD.participation_agreement_date, OLD.media_release_date, OLD.status, OLD.game_platform_id,
        OLD.parent_email_is_valid, OLD.parent_email_validated_at, OLD.parent_email_invalid_reason,
        OLD.profile_update_token, OLD.profile_update_token_expires, OLD.coach_id
      )
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;

    IF nullif(lower(btrim(NEW.parent_email)), '') IS DISTINCT FROM nullif(lower(btrim(OLD.parent_email)), '') THEN
      NEW.parent_email_is_valid := NULL;
      NEW.parent_email_validated_at := NULL;
      NEW.parent_email_invalid_reason := NULL;
    END IF;

    -- Changes outside the derivation (for example active/inactive) keep their existing behavior.
    IF ROW(NEW.grade, NEW.gender, NEW.race, NEW.ethnicity, NEW.level_of_technology,
           NEW.years_competing, NEW.is_18_or_over, NEW.email_school, NEW.parent_name, NEW.parent_email)
      IS NOT DISTINCT FROM
       ROW(OLD.grade, OLD.gender, OLD.race, OLD.ethnicity, OLD.level_of_technology,
           OLD.years_competing, OLD.is_18_or_over, OLD.email_school, OLD.parent_name, OLD.parent_email)
    THEN
      RETURN NEW;
    END IF;
  END IF;

  NEW.status := public.derive_competitor_status(NEW);
  RETURN NEW;
END;
$old_guard$, $updated_guard$
BEGIN
  -- A verified human session is still the DB actor in a Next.js server route.
  IF current_user IN ('postgres', 'supabase_admin', 'service_role', 'coach_app', 'coach_admin') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.participation_agreement_date IS NOT NULL
      OR NEW.media_release_date IS NOT NULL
      OR NEW.status IS DISTINCT FROM 'pending'
      OR NEW.game_platform_id IS NOT NULL
      OR NEW.parent_email_is_valid IS NOT NULL
      OR NEW.parent_email_validated_at IS NOT NULL
      OR NEW.parent_email_invalid_reason IS NOT NULL
      OR NEW.profile_update_token IS NOT NULL
      OR NEW.profile_update_token_expires IS NOT NULL
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;
    -- The existing set_profile_update_token trigger runs after this guard.
  ELSE
    IF ROW(
        NEW.participation_agreement_date, NEW.media_release_date, NEW.status, NEW.game_platform_id,
        NEW.parent_email_is_valid, NEW.parent_email_validated_at, NEW.parent_email_invalid_reason,
        NEW.profile_update_token, NEW.profile_update_token_expires, NEW.coach_id
      ) IS DISTINCT FROM ROW(
        OLD.participation_agreement_date, OLD.media_release_date, OLD.status, OLD.game_platform_id,
        OLD.parent_email_is_valid, OLD.parent_email_validated_at, OLD.parent_email_invalid_reason,
        OLD.profile_update_token, OLD.profile_update_token_expires, OLD.coach_id
      )
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;

    IF nullif(lower(btrim(NEW.parent_email)), '') IS DISTINCT FROM nullif(lower(btrim(OLD.parent_email)), '') THEN
      NEW.parent_email_is_valid := NULL;
      NEW.parent_email_validated_at := NULL;
      NEW.parent_email_invalid_reason := NULL;
    END IF;

    -- Changes outside the derivation (for example active/inactive) keep their existing behavior.
    IF ROW(NEW.grade, NEW.gender, NEW.race, NEW.ethnicity, NEW.level_of_technology,
           NEW.years_competing, NEW.is_18_or_over, NEW.email_school, NEW.parent_name, NEW.parent_email)
      IS NOT DISTINCT FROM
       ROW(OLD.grade, OLD.gender, OLD.race, OLD.ethnicity, OLD.level_of_technology,
           OLD.years_competing, OLD.is_18_or_over, OLD.email_school, OLD.parent_name, OLD.parent_email)
    THEN
      RETURN NEW;
    END IF;
  END IF;

  NEW.status := public.derive_competitor_status(NEW);
  RETURN NEW;
END;
$updated_guard$
      )
  ) THEN RAISE EXCEPTION 'Central workload grants prerequisites do not match'; END IF;
END;
$preflight$;

INSERT INTO storage.buckets(id,name,public)
VALUES ('monday-cache','monday-cache',false)
ON CONFLICT (id) DO NOTHING;

DO $private_buckets$
BEGIN
  IF EXISTS (
    SELECT FROM pg_temp.central_grants g WHERE g.kind = 'storage'
      AND NOT EXISTS (SELECT FROM storage.buckets b WHERE b.id = g.bucket AND NOT b.public)
  ) THEN RAISE EXCEPTION 'Central workload Storage bucket is missing or public'; END IF;
END;
$private_buckets$;

CREATE OR REPLACE FUNCTION public.guard_competitor_server_owned_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  -- A verified human session is still the DB actor in a Next.js server route.
  IF current_user IN ('postgres', 'supabase_admin', 'service_role', 'coach_app', 'coach_admin') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.participation_agreement_date IS NOT NULL
      OR NEW.media_release_date IS NOT NULL
      OR NEW.status IS DISTINCT FROM 'pending'
      OR NEW.game_platform_id IS NOT NULL
      OR NEW.parent_email_is_valid IS NOT NULL
      OR NEW.parent_email_validated_at IS NOT NULL
      OR NEW.parent_email_invalid_reason IS NOT NULL
      OR NEW.profile_update_token IS NOT NULL
      OR NEW.profile_update_token_expires IS NOT NULL
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;
    -- The existing set_profile_update_token trigger runs after this guard.
  ELSE
    IF ROW(
        NEW.participation_agreement_date, NEW.media_release_date, NEW.status, NEW.game_platform_id,
        NEW.parent_email_is_valid, NEW.parent_email_validated_at, NEW.parent_email_invalid_reason,
        NEW.profile_update_token, NEW.profile_update_token_expires, NEW.coach_id
      ) IS DISTINCT FROM ROW(
        OLD.participation_agreement_date, OLD.media_release_date, OLD.status, OLD.game_platform_id,
        OLD.parent_email_is_valid, OLD.parent_email_validated_at, OLD.parent_email_invalid_reason,
        OLD.profile_update_token, OLD.profile_update_token_expires, OLD.coach_id
      )
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Competitor workflow fields are server-managed';
    END IF;

    IF nullif(lower(btrim(NEW.parent_email)), '') IS DISTINCT FROM nullif(lower(btrim(OLD.parent_email)), '') THEN
      NEW.parent_email_is_valid := NULL;
      NEW.parent_email_validated_at := NULL;
      NEW.parent_email_invalid_reason := NULL;
    END IF;

    -- Changes outside the derivation (for example active/inactive) keep their existing behavior.
    IF ROW(NEW.grade, NEW.gender, NEW.race, NEW.ethnicity, NEW.level_of_technology,
           NEW.years_competing, NEW.is_18_or_over, NEW.email_school, NEW.parent_name, NEW.parent_email)
      IS NOT DISTINCT FROM
       ROW(OLD.grade, OLD.gender, OLD.race, OLD.ethnicity, OLD.level_of_technology,
           OLD.years_competing, OLD.is_18_or_over, OLD.email_school, OLD.parent_name, OLD.parent_email)
    THEN
      RETURN NEW;
    END IF;
  END IF;

  NEW.status := public.derive_competitor_status(NEW);
  RETURN NEW;
END;
$function$;

CREATE TEMP TABLE central_expected ON COMMIT DROP AS
SELECT g.*, CASE g.kind WHEN 'routine' THEN
  to_regprocedure(format('%I.%I(%s)',g.schema_name,g.object_name,g.arguments))::oid
  WHEN 'schema' THEN to_regnamespace(g.object_name)::oid
  ELSE to_regclass(format('%I.%I',g.schema_name,g.object_name))::oid END AS object_id,
  g.role_name::regrole::oid AS role_id,
  CASE WHEN g.bucket IS NULL THEN 'true' ELSE format('(bucket_id = %L::text)',g.bucket) END AS expression
FROM pg_temp.central_grants g;

DO $grants_and_policies$
DECLARE
  grant_row record;
  existing_policy pg_policy;
  policy_using text;
  policy_check text;
BEGIN
  FOR grant_row IN SELECT DISTINCT kind, schema_name, object_name, arguments, privilege, role_name
    FROM pg_temp.central_expected
    ORDER BY kind, schema_name, object_name, arguments, privilege, role_name
  LOOP
    CASE grant_row.kind
      WHEN 'routine' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%I(%s) TO %I',
        grant_row.schema_name,grant_row.object_name,grant_row.arguments,grant_row.role_name);
      WHEN 'schema' THEN EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',grant_row.object_name,grant_row.role_name);
      ELSE EXECUTE format('GRANT %s ON TABLE %I.%I TO %I',
        grant_row.privilege,grant_row.schema_name,grant_row.object_name,grant_row.role_name);
    END CASE;
  END LOOP;

  FOR grant_row IN SELECT * FROM pg_temp.central_expected WHERE policy_name IS NOT NULL ORDER BY policy_name LOOP
    policy_using := CASE WHEN grant_row.privilege <> 'INSERT' THEN grant_row.expression END;
    policy_check := CASE WHEN grant_row.privilege IN ('INSERT','UPDATE') THEN grant_row.expression END;

    SELECT p.* INTO existing_policy FROM pg_policy p WHERE p.polrelid = grant_row.object_id
      AND p.polname = grant_row.policy_name;
    IF NOT FOUND THEN
      EXECUTE format('CREATE POLICY %I ON %I.%I AS PERMISSIVE FOR %s TO %I%s%s',
        grant_row.policy_name,grant_row.schema_name,grant_row.object_name,grant_row.privilege,grant_row.role_name,
        CASE WHEN policy_using IS NULL THEN '' ELSE format(' USING (%s)',policy_using) END,
        CASE WHEN policy_check IS NULL THEN '' ELSE format(' WITH CHECK (%s)',policy_check) END
      );
    ELSIF NOT existing_policy.polpermissive OR existing_policy.polcmd::text <> grant_row.command
      OR existing_policy.polroles <> ARRAY[grant_row.role_id]
      OR pg_get_expr(existing_policy.polqual,existing_policy.polrelid) IS DISTINCT FROM policy_using
      OR pg_get_expr(existing_policy.polwithcheck,existing_policy.polrelid) IS DISTINCT FROM policy_check
    THEN RAISE EXCEPTION 'Central workload policy differs: %', grant_row.policy_name; END IF;
    EXECUTE format('COMMENT ON POLICY %I ON %I.%I IS %L',
      grant_row.policy_name,grant_row.schema_name,grant_row.object_name,'coach-dashboard Phase B central workload grants');
  END LOOP;
END;
$grants_and_policies$;

CREATE TEMP TABLE central_acl_after ON COMMIT DROP AS
SELECT 'relation'::text AS kind, c.oid AS object_id, 0::integer AS column_id, acl.grantor, acl.grantee,
  acl.privilege_type, acl.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner))) acl
WHERE n.nspname IN ('public','storage') AND c.relkind IN ('r','p','v','m','f','S')
UNION ALL
SELECT 'column', c.oid, a.attnum, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
CROSS JOIN LATERAL aclexplode(a.attacl) acl
WHERE n.nspname IN ('public','storage')
UNION ALL
SELECT 'routine', p.oid, 0, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) acl
WHERE n.nspname IN ('public','storage')
UNION ALL
SELECT 'schema', n.oid, 0, acl.grantor, acl.grantee, acl.privilege_type, acl.is_grantable
FROM pg_namespace n
CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n',n.nspowner))) acl
WHERE n.nspname IN ('public','storage');

DO $verify_acl$
BEGIN
  IF EXISTS (
    SELECT FROM (SELECT * FROM pg_temp.central_acl_before EXCEPT SELECT * FROM pg_temp.central_acl_after) removed
  ) OR EXISTS (
    SELECT FROM (SELECT * FROM pg_temp.central_acl_after EXCEPT SELECT * FROM pg_temp.central_acl_before) added
    WHERE added.is_grantable OR added.column_id <> 0 OR NOT EXISTS (
      SELECT FROM pg_temp.central_expected e WHERE e.object_id = added.object_id AND e.role_id = added.grantee
        AND e.privilege = added.privilege_type
        AND added.kind = CASE WHEN e.kind IN ('routine','schema') THEN e.kind ELSE 'relation' END
    )
  ) OR EXISTS (
    SELECT FROM pg_temp.central_expected e WHERE NOT EXISTS (
      SELECT FROM pg_temp.central_acl_after acl WHERE acl.object_id = e.object_id AND acl.grantee = e.role_id
        AND acl.privilege_type = e.privilege AND acl.column_id = 0 AND NOT acl.is_grantable
        AND acl.kind = CASE WHEN e.kind IN ('routine','schema') THEN e.kind ELSE 'relation' END
    )
  ) OR EXISTS (
    SELECT FROM pg_temp.central_policy_before before
    LEFT JOIN pg_policy p ON p.oid = before.oid
    WHERE p.oid IS NULL OR ROW(p.polrelid,p.polname,p.polcmd,p.polroles,p.polpermissive,
      pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid))
      IS DISTINCT FROM ROW(before.polrelid,before.polname,before.polcmd,before.polroles,before.polpermissive,
        before.using_expr,before.check_expr)
  ) OR EXISTS (
    SELECT FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public','storage') AND NOT EXISTS (SELECT FROM pg_temp.central_policy_before b WHERE b.oid = p.oid)
      AND NOT EXISTS (SELECT FROM pg_temp.central_expected e WHERE e.object_id = p.polrelid AND e.policy_name = p.polname)
  ) THEN RAISE EXCEPTION 'Central workload grant verification failed'; END IF;
END;
$verify_acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
