-- Synthetic rows in the shapes the SkillBit migration must change or leave alone.
-- The replay script loads this, the migration and its row assertions in one rolled-back transaction.
INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
VALUES ('a0000000-0000-4000-8000-000000015001', 'coach-15001@example.invalid', '{"provider":"email"}', '{}');
INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name)
VALUES ('a0000000-0000-4000-8000-000000015001', 'coach-15001@example.invalid', 'Fixture Coach', 'Fixture', 'Coach', 'Fixture school')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.competitors (id, coach_id, first_name, last_name, is_18_or_over)
VALUES ('b0000000-0000-4000-8000-000000015001', 'a0000000-0000-4000-8000-000000015001', 'Fixture', 'Student', true);

INSERT INTO public.game_platform_profiles
  (coach_id, competitor_id, metactf_role, synced_user_id, metactf_user_id, metactf_username, status, sync_error)
VALUES
  (NULL, 'b0000000-0000-4000-8000-000000015001', 'user', 'b0000000-0000-4000-8000-000000015001', 9001, 'fixture-student', 'error', 'fixture error'),
  ('a0000000-0000-4000-8000-000000015001', NULL, 'coach', 'a0000000-0000-4000-8000-000000015001', 9002, 'fixture-coach', 'approved', NULL);
INSERT INTO public.game_platform_sync_state (synced_user_id, last_odl_synced_at, last_result)
VALUES
  ('b0000000-0000-4000-8000-000000015001', '2026-11-01 10:00:00+00', 'success'),
  ('a0000000-0000-4000-8000-000000015001', '2026-11-01 10:00:00+00', 'success');

INSERT INTO public.job_queue (task_type, payload, expires_at) VALUES
  ('game_platform_sync', '{"fixture":15001}', '2026-12-14 00:00:00+00'),
  ('game_platform_totals_sweep', '{"fixture":15001}', '2026-12-14 00:00:00+00'),
  ('game_platform_profile_refresh', '{"fixture":15001}', NULL),
  ('game_platform_onboard_competitors', '{"fixture":15001}', NULL),
  ('game_platform_onboard_coaches', '{"fixture":15001}', NULL),
  ('game_platform_flash_ctf_sync', '{"fixture":15001}', NULL);
